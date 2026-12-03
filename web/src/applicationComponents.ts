type ReferenceField = { label: string; placeholder: string }

const screenRoute = { label: 'Screen route', placeholder: '/path' }
const endpoint = { label: 'Endpoint', placeholder: 'POST /api/resource' }
const destination = { label: 'Redirect destination', placeholder: '/path or https://example.com' }
const resource = { label: 'Resource', placeholder: 'Collection, table, or object key' }
const event = { label: 'Event or topic', placeholder: 'order.created' }

export const componentGroups = [
  { label: 'Screens and navigation', hue: 230, components: [
    { kind: 'Screen', icon: 'M3 5h18v12H3zM8 21h8M12 17v4', reference: screenRoute },
    { kind: 'Form', icon: 'M5 3h14v18H5zM8 8h8M8 12h8M8 16h5', reference: screenRoute },
    { kind: 'Modal', icon: 'M3 4h18v16H3zM7 8h10v8H7z' },
    { kind: 'Wizard', icon: 'M3 19h5v-5h5V9h5V4h3', reference: screenRoute },
    { kind: 'Dashboard', icon: 'M3 3h8v10H3zM13 3h8v6h-8zM13 11h8v10h-8zM3 15h8v6H3z', reference: screenRoute },
    { kind: 'List view', icon: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01', reference: screenRoute },
    { kind: 'Detail view', icon: 'M4 3h16v18H4zM8 7h8v5H8zM8 15h8M8 18h5', reference: screenRoute },
    { kind: 'Search', icon: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm4.6-1.9L20 20', reference: screenRoute },
    { kind: 'Redirect', icon: 'M4 19v-8a4 4 0 0 1 4-4h12M16 3l4 4-4 4', reference: destination },
  ] },
  { label: 'Authentication and access', hue: 290, components: [
    { kind: 'Sign in', icon: 'M10 17l5-5-5-5M15 12H3M14 3h6v18h-6', reference: screenRoute },
    { kind: 'Sign up', icon: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM2 21c0-3.9 3.1-6 7-6s7 2.1 7 6M19 8v6M16 11h6', reference: screenRoute },
    { kind: 'Password reset', icon: 'M7.5 15.5a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM11.5 11.5H21M18 11.5v3M21 11.5v2', reference: screenRoute },
    { kind: 'OTP verification', icon: 'M7 2h10v20H7zM10 11h.01M12 11h.01M14 11h.01M11 18h2', reference: screenRoute },
    { kind: 'Permission check', icon: 'M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6l8-3ZM9 12l2 2 4-4', reference: { label: 'Required role or permission', placeholder: 'e.g. orders:write' } },
  ] },
  { label: 'Logic and integrations', hue: 155, components: [
    { kind: 'Action', icon: 'M7 4l13 8-13 8V4Z' },
    { kind: 'Decision', icon: 'M12 3l9 9-9 9-9-9 9-9Z' },
    { kind: 'Validation', icon: 'M4 6l2 2 4-4M4 16l2 2 4-4M13 7h8M13 17h8', reference: { label: 'Rule', placeholder: 'e.g. At least one item' } },
    { kind: 'API request', icon: 'M8 4c-2 0-3 1-3 3v2c0 1-1 2-2 3 1 1 2 2 2 3v2c0 2 1 3 3 3M16 4c2 0 3 1 3 3v2c0 1 1 2 2 3-1 1-2 2-2 3v2c0 2-1 3-3 3', reference: endpoint },
    { kind: 'External service', icon: 'M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 9.5 4.3 4.3 0 0 0 7 18Z', reference: { label: 'Service or endpoint', placeholder: 'e.g. Payment provider' } },
    { kind: 'Background job', icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3 2', reference: { label: 'Job name', placeholder: 'e.g. Generate receipt' } },
  ] },
  { label: 'Data and events', hue: 200, components: [
    { kind: 'Data read', icon: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M12 12v6m-3-3 3 3 3-3', reference: resource },
    { kind: 'Data write', icon: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3Zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M12 18v-6m-3 3 3-3 3 3', reference: resource },
    { kind: 'File upload', icon: 'M12 15V3M7 8l5-5 5 5M4 15v5h16v-5', reference: { label: 'Upload destination', placeholder: 'Endpoint or storage bucket' } },
    { kind: 'Event', icon: 'M13 2 4 14h7l-1 8 9-12h-7l1-8Z', reference: event },
    { kind: 'Notification', icon: 'M6 16v-5a6 6 0 1 1 12 0v5l2 2H4l2-2ZM10 21h4', reference: { label: 'Channel', placeholder: 'e.g. Email, SMS, or push' } },
  ] },
  { label: 'States and outcomes', hue: 330, components: [
    { kind: 'Loading state', icon: 'M12 3a9 9 0 1 0 9 9' },
    { kind: 'Empty state', icon: 'M4 13l2-8h12l2 8v6H4v-6Zm0 0h5l1 2h4l1-2h5' },
    { kind: 'Confirmation', icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01' },
    { kind: 'Error state', icon: 'M12 3 2 20h20L12 3ZM12 10v4M12 17h.01' },
    { kind: 'Success state', icon: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 12l3 3 5-6' },
    { kind: 'Outcome', icon: 'M5 21V4h12l-2 4 2 4H5' },
  ] },
] as const satisfies readonly { label: string; hue: number; components: readonly { kind: string; icon: string; reference?: ReferenceField }[] }[]

export type StepKind = typeof componentGroups[number]['components'][number]['kind']

const components = new Map<string, { group: string; hue: number; icon: string; reference?: ReferenceField }>()
for (const group of componentGroups) {
  for (const component of group.components) {
    components.set(component.kind, {
      group: group.label,
      hue: group.hue,
      icon: component.icon,
      reference: 'reference' in component ? component.reference : undefined,
    })
  }
}

export function isStepKind(value: unknown): value is StepKind {
  return typeof value === 'string' && components.has(value)
}

export function stepComponent(kind: StepKind) {
  return components.get(kind)
}

// accent: the step's group color; lightness comes from the theme's --k-l.
export const stepAccent = (kind: StepKind) => `oklch(var(--k-l) var(--k-c) ${stepComponent(kind)?.hue ?? 0})`

