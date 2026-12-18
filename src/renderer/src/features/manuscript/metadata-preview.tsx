import type { ManuscriptBrief, Section } from '../../../../shared/contracts/manuscript'
import { briefTextFields } from './brief-fields'

export interface PreviewGroup {
  title: string
  fields: Array<{ label: string; value: string }>
}

export function briefPreviewGroups(brief: ManuscriptBrief): PreviewGroup[] {
  return [
    { title: '', fields: briefTextFields.map(({ key, label }) => ({ label, value: brief[key] })) }
  ]
}

export function outlinePreviewGroups(sections: readonly Section[]): PreviewGroup[] {
  const children = new Map<string | null, Section[]>()
  for (const section of sections) {
    const siblings = children.get(section.parentSectionId) ?? []
    siblings.push(section)
    children.set(section.parentSectionId, siblings)
  }
  const groups: PreviewGroup[] = []
  const statuses = { planned: 'Planned', drafting: 'Drafting', completed: 'Completed' }
  const visit = (parent: string | null, prefix: string): void => {
    const siblings = (children.get(parent) ?? []).sort((a, b) => a.position - b.position)
    siblings.forEach((section, index) => {
      const number = prefix ? `${prefix}.${index + 1}` : `${index + 1}`
      groups.push({
        title: `${number} ${section.title}`,
        fields: [
          { label: 'Objective', value: section.objective ?? '' },
          { label: 'Status', value: statuses[section.status] }
        ]
      })
      visit(section.sectionId, number)
    })
  }
  visit(null, '')
  return groups
}

export function previewGroupsToText(groups: readonly PreviewGroup[]): string {
  return groups
    .map(({ title, fields }) =>
      [...(title ? [title] : []), ...fields.map(({ label, value }) => `${label}:\n${value}`)].join(
        '\n\n'
      )
    )
    .join('\n\n')
}
