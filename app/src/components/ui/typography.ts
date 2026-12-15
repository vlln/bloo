/**
 * Single source of truth for UI primitive typography & ink roles.
 * Shared by SectionPanel, PanelRow, CollapsibleSectionRow, and StatusDot so
 * font size, weight, and ink ladder never drift between Settings, Agents, and List views.
 */
export const UI_SECTION_TITLE = 'text-[12px] font-semibold leading-snug text-[var(--text-secondary)]'
export const UI_ROW_TITLE = 'text-[14px] font-normal leading-snug text-[var(--text-primary)]'
export const UI_ROW_TITLE_COMPACT = 'text-[13px] font-normal leading-snug text-[var(--text-primary)]'
export const UI_ROW_SUBTITLE = 'text-[12px] font-normal leading-[16px] text-[var(--text-secondary)]'
export const UI_ROW_META = 'text-[12px] font-normal leading-[16px] text-[var(--text-muted)]'
export const UI_ROW_PLACEHOLDER = 'text-[13px] font-normal leading-snug text-[var(--text-muted)]'
