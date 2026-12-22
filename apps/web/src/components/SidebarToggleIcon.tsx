export function SidebarToggleIcon({collapsed, right = false}: {collapsed: boolean; right?: boolean}) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <g transform={right ? 'translate(24 0) scale(-1 1)' : undefined}>
      <rect x="2.5" y="4" width="19" height="16" rx="3" />
      <path d="M8.5 4v16" />
      <path d={collapsed ? 'm13 9 3 3-3 3' : 'm16 9-3 3 3 3'} />
    </g>
  </svg>;
}
