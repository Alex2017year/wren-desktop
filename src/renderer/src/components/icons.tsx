// Simple line icons (24×24, stroke = currentColor).
type P = { size?: number; className?: string }

function svg(d: React.ReactNode) {
  return function Icon({ size = 18, className }: P): React.JSX.Element {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden
      >
        {d}
      </svg>
    )
  }
}

export const IconSidebar = svg(
  <>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M9 4v16" />
  </>
)
export const IconPanelRight = svg(
  <>
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <path d="M15 4v16" />
  </>
)
export const IconEdit = svg(
  <>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
  </>
)
export const IconSearch = svg(
  <>
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </>
)
export const IconPlug = svg(
  <>
    <path d="M9 2v5M15 2v5" />
    <path d="M6 7h12v4a6 6 0 0 1-12 0Z" />
    <path d="M12 17v5" />
  </>
)
export const IconChat = svg(<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" />)
export const IconChats = svg(
  <>
    <path d="M17 9a6 6 0 0 1-8.7 5.3L4 15.5l1.1-3.6A6 6 0 1 1 17 9Z" />
    <path d="M10.5 17.5A6 6 0 0 0 19 19.5l2 .5-.6-2.6A6 6 0 0 0 19.8 10" />
  </>
)
export const IconGear = svg(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" />
  </>
)
export const IconPlus = svg(<path d="M12 5v14M5 12h14" />)
export const IconX = svg(<path d="M6 6l12 12M18 6 6 18" />)
export const IconArrowUp = svg(<path d="M12 19V5M5 12l7-7 7 7" />)
export const IconStop = svg(<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none" />)
export const IconChevronDown = svg(<path d="m6 9 6 6 6-6" />)
export const IconChevronLeft = svg(<path d="m15 18-6-6 6-6" />)
export const IconChevronRight = svg(<path d="m9 18 6-6-6-6" />)
export const IconReload = svg(
  <>
    <path d="M20 11a8 8 0 1 0-2.3 5.7" />
    <path d="M20 4v7h-7" />
  </>
)
export const IconExpand = svg(<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />)
export const IconCollapse = svg(<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" />)
export const IconPaperclip = svg(<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7l9-9a3.5 3.5 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8.5-8.5" />)
export const IconGlobe = svg(
  <>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </>
)
export const IconTarget = svg(
  <>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
  </>
)
export const IconMonitor = svg(
  <>
    <rect x="3" y="4" width="18" height="12" rx="2" />
    <path d="M8 20h8M12 16v4" />
  </>
)
export const IconPage = svg(
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
    <path d="M14 3v5h5M9 13h6M9 17h6" />
  </>
)
export const IconFolder = svg(<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />)
export const IconMore = svg(
  <>
    <circle cx="5" cy="12" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
    <circle cx="19" cy="12" r="1" fill="currentColor" />
  </>
)
export const IconSparkle = svg(<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z" />)
export const IconCopy = svg(
  <>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V5a2 2 0 0 1 2-2h10" />
  </>
)
export const IconInsert = svg(
  <>
    <path d="M4 12h12M12 6l6 6-6 6" />
    <path d="M20 4v16" />
  </>
)
export const IconOpenOut = svg(<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4" />)
export const IconCheck = svg(<path d="m5 12 5 5L20 7" />)
export const IconTrash = svg(
  <>
    <path d="M4 7h16M10 11v6M14 11v6" />
    <path d="M6 7l1 13h10l1-13M9 7V4h6v3" />
  </>
)
export const IconLink = svg(
  <>
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1" />
    <path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />
  </>
)
export const IconMic = svg(
  <>
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </>
)
export const IconMemory = svg(
  <>
    <path d="M12 4a4 4 0 0 0-4 4v.3A3.5 3.5 0 0 0 5 12a3.5 3.5 0 0 0 2 3.2V16a4 4 0 0 0 5 3.9A4 4 0 0 0 17 16v-.8a3.5 3.5 0 0 0 2-3.2 3.5 3.5 0 0 0-3-3.7V8a4 4 0 0 0-4-4Z" />
    <path d="M12 4v16M9 10h3M12 14h3" />
  </>
)
export const IconClock = svg(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </>
)
