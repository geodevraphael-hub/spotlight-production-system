"use client";

import { Children, isValidElement, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ChevronDown, Search } from "lucide-react";

type Option = { value: string; label: string; disabled: boolean };

function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || node === false || node === true) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join("");
  if (isValidElement(node)) return nodeText((node.props as { children?: ReactNode }).children);
  return "";
}

// Collect the <option> children (including those produced by .map()/fragments) so
// the searchable popup can mirror exactly what a native <select> would show.
function collectOptions(children: ReactNode, out: Option[]) {
  Children.forEach(children, (child) => {
    if (!isValidElement(child)) return;
    if (child.type === "option") {
      const props = child.props as { value?: unknown; children?: ReactNode; disabled?: boolean };
      const label = nodeText(props.children);
      const value = props.value !== undefined ? String(props.value) : label;
      out.push({ value, label: label || value, disabled: Boolean(props.disabled) });
    } else {
      const props = child.props as { children?: ReactNode };
      if (props && props.children) collectOptions(props.children, out);
    }
  });
}

type SearchSelectProps = {
  value?: string | number;
  defaultValue?: string | number;
  onChange?: (event: { target: { value: string }; currentTarget: { value: string }; value: string }) => void;
  onFocus?: () => void;
  name?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
  children?: ReactNode;
  "aria-label"?: string;
};

export default function SearchSelect({ value, defaultValue, onChange, onFocus, name, required, disabled, className, children, "aria-label": ariaLabel }: SearchSelectProps) {
  const options = useMemo(() => { const out: Option[] = []; collectOptions(children, out); return out; }, [children]);
  const controlled = value !== undefined;
  const [internal, setInternal] = useState<string>(() => (defaultValue !== undefined ? String(defaultValue) : options[0]?.value ?? ""));
  const current = controlled ? String(value) : internal;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(-1);
  const listId=useId();
  const container = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const mirror = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    searchRef.current?.focus();
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(()=>{if(open&&activeIndex>=0)activeRef.current?.scrollIntoView({block:"nearest",inline:"nearest"});},[open,activeIndex]);

  const selected = options.find((option) => option.value === current);
  const filtered = query ? options.filter((option) => option.label.toLowerCase().includes(query.toLowerCase())) : options;

  function choose(next: string) {
    if (!controlled) setInternal(next);
    setOpen(false);
    setQuery("");
    onChange?.({ target: { value: next }, currentTarget: { value: next }, value: next });
    // Keep the hidden native select in sync so its constraint validation reflects the pick.
    if (mirror.current) mirror.current.value = next;
    triggerRef.current?.focus();
  }
  function reveal() {
    setQuery("");
    setActiveIndex(-1);
    setOpen(true);
  }

  return (
    <div className={`search-select${disabled ? " search-select--disabled" : ""}${className ? ` ${className}` : ""}`} ref={container}
      onBlur={event=>{if(!event.currentTarget.contains(event.relatedTarget))setOpen(false);}}
      onKeyDown={event=>{if(open&&event.key==="Escape"){event.stopPropagation();setOpen(false);triggerRef.current?.focus();}}}>
      {/* A real, focusable-but-hidden native select preserves FormData submission and required validation. */}
      <select
        ref={mirror}
        className="search-select-native"
        name={name}
        required={required}
        disabled={disabled}
        aria-hidden="true"
        tabIndex={-1}
        value={current}
        onChange={() => { /* driven by the popup */ }}
      >
        {children}
      </select>
      <button
        ref={triggerRef}
        type="button"
        className="search-select-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open?listId:undefined}
        aria-label={ariaLabel}
        onFocus={onFocus}
        onClick={() => { onFocus?.(); if(open)setOpen(false);else reveal(); }}
        onKeyDown={event=>{if(!open&&(event.key==="ArrowDown"||event.key==="ArrowUp")){event.preventDefault();reveal();}}}
      >
        <span className={selected && selected.value !== "" ? "" : "search-select-placeholder"}>{selected ? selected.label : (options[0]?.label ?? "Select")}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="search-select-panel">
          <div className="search-select-search">
            <Search size={14} aria-hidden="true" />
            <input ref={searchRef} value={query} onChange={event=>{setQuery(event.target.value);setActiveIndex(-1);}} placeholder="Search options" aria-label={ariaLabel?`Filter ${ariaLabel.toLowerCase()}`:"Filter options"}
              role="combobox" aria-autocomplete="list" aria-controls={listId} aria-expanded="true" aria-activedescendant={filtered[activeIndex]?`${listId}-${activeIndex}`:undefined}
              onKeyDown={event=>{
                if(event.key==="ArrowDown"||event.key==="ArrowUp"){
                  event.preventDefault();
                  const next=filtered.map((option,index)=>option.disabled?-1:index).filter(index=>index!==-1);
                  if(!next.length)return;
                  const from=next.indexOf(activeIndex);
                  setActiveIndex(next[from<0?(event.key==="ArrowDown"?0:next.length-1):(from+(event.key==="ArrowDown"?1:-1)+next.length)%next.length]);
                }
                if(event.key==="Enter"){
                  event.preventDefault();
                  const choice=filtered[activeIndex]??filtered.find(option=>!option.disabled);
                  if(choice&&!choice.disabled)choose(choice.value);
                }
              }}/>
          </div>
          <ul id={listId} role="listbox" aria-label={ariaLabel||"Options"}>
            {filtered.map((option,index) => (
              <li key={option.value} role="presentation">
                <button ref={index===activeIndex?activeRef:undefined} id={`${listId}-${index}`} type="button" role="option" aria-selected={option.value === current} disabled={option.disabled} tabIndex={-1} className={`${option.value === current ? "is-selected" : ""} ${index===activeIndex?"is-keyboard-active":""}`} onClick={() => choose(option.value)}>
                  {option.label || "—"}
                </button>
              </li>
            ))}
          </ul>
          {filtered.length===0&&<p className="search-select-empty" role="status">No matching options</p>}
        </div>
      )}
    </div>
  );
}
