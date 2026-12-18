"""Compile an assembled snapshot. The container is the isolation boundary."""

import base64
import binascii
import ctypes
import gzip
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import resource
import stat
import subprocess
import struct
import sys
import time
import warnings

MIB = 1024 * 1024
WORK = Path('/work')
SOURCE = WORK / 'source'
BUNDLE = '/compiler/bundle.zip'
MAX_INPUT = 48 * MIB
MAX_PDF = 32 * MIB
MAX_LOG = 4 * MIB
MAX_SYNC = 24 * MIB
MAX_FILES = 1024
MAX_PAGES = 2000
MAX_POSITIONS = 100_000
ENGINE = '/compiler/tectonic'
ENV = {
    'HOME': '/work/home', 'XDG_CACHE_HOME': '/work/cache',
    'XDG_CONFIG_HOME': '/work/config', 'TMPDIR': '/work', 'LANG': 'C.UTF-8',
    'SOURCE_DATE_EPOCH': '946684800', 'FONTCONFIG_FILE': '/compiler/fonts.conf',
    'RAYON_NUM_THREADS': '1',
}


class Failure(Exception):
    def __init__(self, code, line=None):
        super().__init__(code)
        self.code = code
        self.line = line


def require_isolation():
    cgroup = Path('/sys/fs/cgroup')
    status = Path('/proc/self/status').read_text(encoding='ascii')
    routes = Path('/proc/net/dev').read_text(encoding='ascii').splitlines()[2:]
    fs = os.statvfs(WORK)
    if (os.getuid() != 65532 or os.getpid() != 1 or not os.statvfs('/').f_flag & os.ST_RDONLY
            or fs.f_blocks * fs.f_frsize > 160 * MIB or fs.f_files > 2048
            or not re.search(r'^NoNewPrivs:\s+1$', status, re.MULTILINE)
            or not re.search(r'^Seccomp:\s+2$', status, re.MULTILINE)
            or not re.search(r'^CapBnd:\s+0+$', status, re.MULTILINE)
            or not routes or any(route.split(':', 1)[0].strip() != 'lo' for route in routes)
            or int((cgroup / 'memory.max').read_text()) > 768 * MIB
            or int((cgroup / 'memory.swap.max').read_text()) != 0
            or int((cgroup / 'pids.max').read_text()) > 16):
        raise Failure('unavailable')
    # Reject implicit runtime mounts such as host secrets and shared directories.
    allowed = {'/', '/work', '/proc', '/sys', '/sys/fs/cgroup', '/dev',
               '/dev/pts', '/dev/mqueue', '/dev/shm', '/etc/hostname',
               '/etc/resolv.conf', '/run/.containerenv', '/.containerenv'}
    work_tmpfs = False
    for mount in Path('/proc/self/mountinfo').read_text().splitlines():
        left, right = mount.split(' - ', 1)
        _, _, _, _, dst, options, *_ = left.split()
        if dst == '/work':
            work_tmpfs = right.startswith('tmpfs ') and {'noexec', 'nosuid', 'nodev'} <= set(options.split(','))
        if dst not in allowed and not dst.startswith(('/proc/', '/sys/')):
            raise Failure('unavailable')
    if not work_tmpfs or not Path(ENGINE).is_file() or not Path(BUNDLE).is_file():
        raise Failure('unavailable')


def stage():
    cap = (MAX_INPUT // 3 + 512) * 4 + 128 * 1024
    payload = sys.stdin.buffer.read(cap + 1)
    if len(payload) > cap:
        raise Failure('limit')
    try:
        files = json.loads(payload)
    except (ValueError, RecursionError) as err:
        raise Failure('source') from err
    if not isinstance(files, list) or not 1 <= len(files) <= 512:
        raise Failure('source')
    os.umask(0o077)
    SOURCE.mkdir()
    seen = {}
    size = 0
    for entry in files:
        if not isinstance(entry, list) or len(entry) != 2 or not all(isinstance(s, str) for s in entry):
            raise Failure('source')
        name, encoded = entry
        if (len(name) > 240 or name in seen or not re.fullmatch(
                r'[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?:/[A-Za-z0-9][A-Za-z0-9._-]{0,127})*', name)
                or Path(name).suffix not in {'.tex', '.png', '.jpg', '.jpeg', '.pdf'}
                or name == 'main.pdf'):
            raise Failure('source')
        try:
            data = base64.b64decode(encoded, validate=True)
            size += len(data)
            if size > MAX_INPUT:
                raise Failure('limit')
            path = SOURCE / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as stream:
                stream.write(data)
            path.chmod(0o400)
        except (binascii.Error, ValueError, FileExistsError, NotADirectoryError) as err:
            raise Failure('source') from err
        seen[name] = data.count(b'\n') + 1 if name.endswith('.tex') else 0
    if 'main.tex' not in seen:
        raise Failure('source')
    main = (SOURCE / 'main.tex').read_bytes()
    if not re.match(rb'\s*\\documentclass\[[^]\r\n]*\bfontset=fandol\b[^]\r\n]*\]\{ctexart\}', main):
        raise Failure('source')
    return seen


def bounded(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size == 0:
            raise Failure('output')
        if info.st_size > limit:
            raise Failure('limit')
        data = stream.read(limit + 1)
        if len(data) != info.st_size:
            raise Failure('output')
        return data


FINDINGS = [
    ('glyph', r'missing character:|missing glyph'),
    ('asset', r"file .* (?:not found|does not exist)|unable to load picture|cannot find (?:file|image|font)|font .* cannot be found"),
    ('reference', r'(?:reference|citation) .* undefined|(?:undefined|unresolved) (?:reference|citation)'),
    ('unstable', r'label\(s\) may have changed|rerun to (?:get|correct)|rerunfilecheck warning|rerun seems needed'),
]


def inspect_log(log, status, final):
    line = re.search(r'(?m)^l\.(\d{1,7})\s', log)
    number = int(line[1]) if line and 0 < int(line[1]) <= 2_000_000 else None
    if status != 0:
        for code, pattern in FINDINGS[:2]:
            if re.search(pattern, log, re.IGNORECASE):
                raise Failure(code, number)
        if status in (-9, -24, -25):
            raise Failure('limit', number)
        raise Failure('tex', number)
    if re.search(r'(?m)^! |^.*(?:LaTeX|Package [\w-]+) Error:', log):
        raise Failure('tex', number)
    if not re.search(r'(?im)^Output written on .+\(\d+ pages?[,).]', log):
        raise Failure('output')
    if final:
        for code, pattern in FINDINGS:
            if re.search(pattern, log, re.IGNORECASE):
                raise Failure(code, number)
    return bool(re.search(r'(?m)^(?:Over|Under)full \\[hv]box', log))


def aux_state(inventory):
    state = {}
    count = 0
    size = 0
    total_aux = 0
    for root, dirs, names in os.walk(SOURCE, followlinks=False):
        for name in dirs + names:
            path = Path(root) / name
            info = path.lstat()
            count += 1
            size += info.st_size
            if count > MAX_FILES or size > 144 * MIB:
                raise Failure('limit')
            if not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
                raise Failure('output')
            rel = path.relative_to(SOURCE).as_posix()
            if (stat.S_ISREG(info.st_mode) and info.st_size and rel not in inventory
                    and rel not in {'main.pdf', 'main.log', 'main.xdv', 'main.synctex', 'main.synctex.gz'}):
                total_aux += info.st_size
                if total_aux > 8 * MIB:
                    raise Failure('limit')
                data = bounded(path, 4 * MIB)
                if rel.endswith(('.bcf', '.run.xml')) or (rel.endswith('.aux') and b'\\bibdata' in data):
                    raise Failure('source')
                state[rel] = hashlib.sha256(data).digest()
    return state


def engine_limits():
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_PDF, MAX_PDF))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
    # Landlock permits exec only for the pinned, static Tectonic binary.
    # The initial exec and all descendants inherit this restriction.
    libc = ctypes.CDLL(None, use_errno=True)
    execute = 1
    attributes = ctypes.c_uint64(execute)
    ruleset = libc.syscall(444, ctypes.byref(attributes), ctypes.sizeof(attributes), 0)
    if ruleset < 0:
        raise OSError(ctypes.get_errno(), 'Landlock ruleset')
    engine = os.open(ENGINE, os.O_PATH | os.O_CLOEXEC)
    try:
        rule = ctypes.create_string_buffer(struct.pack('=Qi', execute, engine))
        if libc.syscall(445, ruleset, 1, rule, 0) < 0 or libc.syscall(446, ruleset, 0) < 0:
            raise OSError(ctypes.get_errno(), 'Landlock execution restriction')
    finally:
        os.close(engine)
        os.close(ruleset)


def compile_tex(inventory):
    deadline = time.monotonic() + 21
    previous = None
    final = False
    for _ in range(4):
        for output in ('main.pdf', 'main.log', 'main.synctex', 'main.synctex.gz'):
            (SOURCE / output).unlink(missing_ok=True)
        try:
            mode = ['--reruns', '0'] if final else ['--pass', 'tex']
            result = subprocess.run(
                [ENGINE, *mode, '--untrusted', '--only-cached', '--bundle', BUNDLE,
                 '--keep-logs', '--keep-intermediates', '--synctex', 'main.tex'],
                cwd=SOURCE, env=ENV, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, preexec_fn=engine_limits,
                timeout=max(0.01, deadline - time.monotonic()), check=False,
            )
        except subprocess.TimeoutExpired as err:
            raise Failure('timeout') from err
        except subprocess.SubprocessError as err:
            raise Failure('unavailable') from err
        log_path = SOURCE / 'main.log'
        if not log_path.exists():
            raise Failure('output' if result.returncode == 0 else 'tex')
        log = bounded(log_path, MAX_LOG).decode('utf-8', errors='replace')
        inspect_log(log, result.returncode, False)
        current = aux_state(inventory)
        if final:
            if current != previous:
                raise Failure('unstable')
            return inspect_log(log, 0, True), current
        final = current == previous
        previous = current
    raise Failure('unstable')


NODE = re.compile(r'^[\[(vhk$xg](\d+),(\d+)(?:,\d+)?:([+-]?\d+),([+-]?\d+)(?:[: ,].*)?$')


def sync_positions(text, inventory, pages, generated=()):
    if not text.startswith('SyncTeX Version:1\n') or '\nPostamble:\n' not in text or '\nPost scriptum:' not in text:
        raise Failure('output')
    files = {}
    values = {}
    positions = []
    seen = set()
    page = None
    last_page = 0
    content = False
    postamble = False
    for entry in text.splitlines():
        if len(entry) > 4096:
            raise Failure('output')
        if entry.startswith('Input:'):
            _, tag, path = entry.split(':', 2)
            if path.startswith('/work/source/'):
                path = path.removeprefix('/work/source/')
            elif path.startswith('./'):
                path = path[2:]
            # Tectonic emits unnamed inputs for bundled resources. They have
            # no source location and must not enter the application map.
            auxiliary = path in generated and Path(path).suffix in {'.aux', '.toc', '.out', '.lof', '.lot'}
            if (not re.fullmatch(r'[1-9]\d{0,6}', tag, re.ASCII)
                    or (path and path not in inventory and not auxiliary) or tag in files):
                raise Failure('output')
            files[tag] = path
        elif entry == 'Content:':
            if content or any(key not in values for key in ('Unit', 'Magnification', 'X Offset', 'Y Offset')):
                raise Failure('output')
            content = True
        elif not content:
            key, _, value = entry.partition(':')
            if key in {'Unit', 'Magnification', 'X Offset', 'Y Offset'}:
                if key in values or not re.fullmatch(r'[+-]?\d{1,9}', value):
                    raise Failure('output')
                values[key] = int(value)
                if key in {'Unit', 'Magnification'} and values[key] <= 0:
                    raise Failure('output')
        elif entry == 'Postamble:':
            if page is not None or last_page != pages or postamble:
                raise Failure('output')
            postamble = True
        elif entry.startswith('{'):
            if postamble or page is not None or entry != '{' + str(last_page + 1) or last_page >= pages:
                raise Failure('output')
            page = last_page + 1
        elif entry.startswith('}'):
            if page is None or entry != '}' + str(page):
                raise Failure('output')
            last_page = page
            page = None
        elif page is not None and (match := NODE.fullmatch(entry)):
            tag, line, h, v = match.groups()
            if tag == '0':
                continue
            if tag not in files:
                raise Failure('output')
            file = files[tag]
            line = int(line)
            if not 1 <= line <= inventory.get(file, 0):
                continue  # Synthetic TeX nodes can lack a concrete source line.
            scale = values['Unit'] * values['Magnification'] / 1000 / 65781.76
            x = round(int(h) * scale + values['X Offset'] / 65781.76, 4)
            y = round(int(v) * scale + values['Y Offset'] / 65781.76, 4)
            if not all(math.isfinite(coord) and abs(coord) <= 100_000 for coord in (x, y)):
                raise Failure('output')
            key = (file, line, page, x, y)
            if key not in seen:
                if len(seen) == MAX_POSITIONS:
                    raise Failure('limit')
                seen.add(key)
                positions.append(dict(file=file, line=line, page=page, x=x, y=y))
    if not postamble or not positions:
        raise Failure('output')
    return positions


def collect(inventory, overflow, generated):
    from pypdf import PdfReader

    pdf = bounded(SOURCE / 'main.pdf', MAX_PDF)
    if not pdf.startswith(b'%PDF-') or not pdf.rstrip().endswith(b'%%EOF'):
        raise Failure('output')
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')
        document = PdfReader(io.BytesIO(pdf), strict=True)
        pages = len(document.pages)
        if not 1 <= pages <= MAX_PAGES or document.is_encrypted:
            raise Failure('output')
    path = SOURCE / 'main.synctex'
    if path.exists():
        sync = bounded(path, MAX_SYNC)
    else:
        raw = bounded(SOURCE / 'main.synctex.gz', MAX_SYNC)
        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as stream:
            sync = stream.read(MAX_SYNC + 1)
    if len(sync) > MAX_SYNC:
        raise Failure('limit')
    positions = sync_positions(sync.decode('utf-8'), inventory, pages, generated)
    return dict(ok=True, pdf=base64.b64encode(pdf).decode('ascii'),
                sha256=hashlib.sha256(pdf).hexdigest(), pages=pages,
                positions=positions, overflow=overflow)


def main():
    import logging
    logging.disable(logging.CRITICAL)
    try:
        require_isolation()
    except (OSError, ValueError, Failure):
        return dict(ok=False, code='unavailable')
    try:
        inventory = stage()
        return collect(inventory, *compile_tex(inventory))
    except Failure as err:
        reply = dict(ok=False, code=err.code)
        if err.line is not None:
            reply['line'] = err.line
        return reply
    except (OSError, ValueError, EOFError, OverflowError, RecursionError, ImportError) as err:
        import errno
        code = 'limit' if isinstance(err, OSError) and err.errno in {errno.ENOSPC, errno.EFBIG} else 'output'
        return dict(ok=False, code=code)


if __name__ == '__main__':
    try:
        sys.stdout.write(json.dumps(main(), separators=(',', ':'), allow_nan=False))
    except Exception:
        # The runner has no diagnostic channel for raw private source or output.
        sys.stdout.write('{"ok":false,"code":"output"}')
