import { Search } from 'lucide-react';

interface SearchInputProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

export function SearchInput({ label, value, onChange }: SearchInputProps) {
  return (
    <label className="flex h-8 w-full max-w-64 items-center gap-2 rounded-md border border-line-strong/60 bg-panel px-2.5 focus-within:outline-2 focus-within:outline-brand-ink pointer-coarse:h-10">
      <Search aria-hidden className="size-4 shrink-0 text-ink-soft" />
      <span className="sr-only">{label}</span>
      <input
        type="search"
        placeholder={label}
        maxLength={100}
        value={value}
        onChange={({ target }) => {
          onChange(target.value);
        }}
        className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-ink-soft pointer-coarse:text-base"
      />
    </label>
  );
}
