import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

const baseProps = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
  'aria-hidden': true as const,
});

export function CrestEmblem({ size = 36, className }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
      <rect x="2" y="2" width="36" height="36" rx="8" fill="#0F2942" />
      <rect x="4.5" y="4.5" width="31" height="31" rx="5.5" stroke="#C8A24A" strokeWidth="1.2" strokeOpacity="0.85" />
      <path
        d="M20 9.5L29 14V21C29 26.2 25.1 29.8 20 31.5C14.9 29.8 11 26.2 11 21V14L20 9.5Z"
        stroke="#C8A24A"
        strokeWidth="1.6"
        fill="#163A5C"
      />
      <path d="M16 20.5L18.8 23.3L24.5 17.6" stroke="#F4E3B6" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function OverviewIcon({ size = 18, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </svg>
  );
}

export function ShieldCheckIcon({ size = 18, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 3L19 6.5V12C19 16.5 15.8 19.7 12 21C8.2 19.7 5 16.5 5 12V6.5L12 3Z" />
      <path d="M9 12L11.2 14.2L15.2 9.8" />
    </svg>
  );
}

export function QrIcon({ size = 18, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="3" y="3" width="6.5" height="6.5" rx="1" />
      <rect x="14.5" y="3" width="6.5" height="6.5" rx="1" />
      <rect x="3" y="14.5" width="6.5" height="6.5" rx="1" />
      <path d="M14.5 14.5H17.5V17.5H14.5V14.5Z" />
      <path d="M21 14.5V16.5" />
      <path d="M18 21H21V19" />
      <path d="M14.5 21H16" />
    </svg>
  );
}

export function AwardIcon({ size = 18, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="12" cy="9" r="5.5" />
      <path d="M8.5 13.5L7.5 21L12 18.5L16.5 21L15.5 13.5" />
    </svg>
  );
}

export function TimelineIcon({ size = 18, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="6" cy="6" r="2.2" />
      <circle cx="6" cy="12" r="2.2" />
      <circle cx="6" cy="18" r="2.2" />
      <path d="M11 6H20" />
      <path d="M11 12H18" />
      <path d="M11 18H20" />
    </svg>
  );
}

export function UserKeyIcon({ size = 18, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <circle cx="9.5" cy="8" r="3.5" />
      <path d="M3.5 19C3.5 15.8 6.2 13.5 9.5 13.5C11.2 13.5 12.7 14 13.8 15" />
      <circle cx="17.5" cy="15.5" r="2.2" />
      <path d="M19.2 17.2L21.5 19.5" />
    </svg>
  );
}

export function BookIcon({ size = 18, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19.5V19H6.5A2.5 2.5 0 0 0 4 21V5.5Z" />
      <path d="M4 19A2 2 0 0 1 6 17H19.5" />
      <path d="M8.5 8H15.5" />
      <path d="M8.5 12H13.5" />
    </svg>
  );
}

export function RefreshIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M20 12A8 8 0 1 1 17.6 6.3" />
      <path d="M20 4V8.5H15.5" />
    </svg>
  );
}

export function LogOutIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M9 21H5.5A1.5 1.5 0 0 1 4 19.5V4.5A1.5 1.5 0 0 1 5.5 3H9" />
      <path d="M16 17L21 12L16 7" />
      <path d="M21 12H9" />
    </svg>
  );
}

export function CopyIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5V4.5A1.5 1.5 0 0 1 4.5 3H13.5A1.5 1.5 0 0 1 15 4.5V5" />
    </svg>
  );
}

export function CheckIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M5 12.5L9.5 17L19 7" />
    </svg>
  );
}

export function AlertIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M12 4L21 19.5H3L12 4Z" />
      <path d="M12 10V13.8" />
      <circle cx="12" cy="16.7" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function LockIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V7.5A4 4 0 0 1 16 7.5V11" />
    </svg>
  );
}

export function PrinterIcon({ size = 15, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M7 9V4H17V9" />
      <rect x="4" y="9" width="16" height="8" rx="1.5" />
      <rect x="7" y="14" width="10" height="6" />
    </svg>
  );
}

export function ChevronRightIcon({ size = 16, className }: IconProps) {
  return (
    <svg {...baseProps(size, className)}>
      <path d="M9 6L15 12L9 18" />
    </svg>
  );
}
