import type { ReactNode } from 'react';
import { Bees } from './icons/Bees';
import { Deform } from './icons/Deform';
import { Dog } from './icons/Dog';
import { Halloween } from './icons/Halloween';
import { Liberty } from './icons/Liberty';

const NoFilter = () => (
  <svg viewBox="0 0 48 48" aria-hidden="true">
    <circle cx="24" cy="24" r="15" fill="none" stroke="currentColor" strokeWidth="4" />
    <path d="M13 35 35 13" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
  </svg>
);

const icons: Record<string, ReactNode> = {
  none: <NoFilter />,
  dog: <Dog />,
  bees: <Bees />,
  halloween: <Halloween />,
  deform: <Deform />,
  liberty: <Liberty />
};

type Props = {
  filters: PoppFilterInfo[];
  active: string;
  disabled: boolean;
  onSelect: (name: string) => void;
};

export function FilterBar({ filters, active, disabled, onSelect }: Props) {
  return (
    <div className="filter-bar" role="radiogroup" aria-label="Face filters">
      {filters.map((f) => (
        <button
          key={f.name}
          type="button"
          role="radio"
          aria-checked={active === f.name}
          className={`filter-btn${active === f.name ? ' active' : ''}`}
          disabled={disabled}
          onClick={() => onSelect(f.name)}
          title={f.label}
        >
          <span className="filter-icon">{icons[f.name] ?? f.label.slice(0, 1)}</span>
          <span className="filter-label">{f.label}</span>
        </button>
      ))}
    </div>
  );
}
