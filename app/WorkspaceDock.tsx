"use client";

import {useEffect,useRef,useState} from "react";
import {ArrowDownRight, ArrowRight, Menu, Search, X, type LucideIcon} from "lucide-react";

export type WorkspaceItem={id:string;label:string;hint:string;icon:LucideIcon;active?:boolean;open:()=>void};
export type WorkspaceGroup={label:string;items:WorkspaceItem[]};

/** The rail, compact menu and keyboard switcher all use the same permission-filtered destinations. */
export default function WorkspaceDock({groups,shared=false}:{groups:WorkspaceGroup[];shared?:boolean}){
 const dialog=useRef<HTMLDialogElement>(null),search=useRef<HTMLInputElement>(null),trigger=useRef<HTMLButtonElement>(null);
 const [query,setQuery]=useState(""),[focusIndex,setFocusIndex]=useState(0);
 const items=groups.flatMap(group=>group.items);
 const term=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
 const matches=groups.flatMap(group=>group.items.filter(item=>term.every(word=>`${item.label} ${item.hint} ${group.label}`.toLowerCase().includes(word))));
 const active=items.find(item=>item.active);
 function open(){
  if(dialog.current?.open)return;
  setQuery("");setFocusIndex(0);
  dialog.current?.showModal();
  search.current?.focus();
 }
 function choose(item:WorkspaceItem){
  dialog.current?.close();
  item.open();
 }
 useEffect(()=>{
  function keyboard(event:KeyboardEvent){
   if(shared||event.defaultPrevented||event.key.toLowerCase()!=="k"||(!event.metaKey&&!event.ctrlKey))return;
   if(document.querySelector('[role="dialog"][aria-modal="true"],dialog[open]:not(.studio-switcher)'))return;
   event.preventDefault();open();
  }
  window.addEventListener("keydown",keyboard);
  return()=>window.removeEventListener("keydown",keyboard);
 },[shared]);
 if(shared)return <nav className="studio-shared-nav" aria-label="Workspace navigation">{items.map(({id,label,icon:Icon,active,open})=><button type="button" key={id} aria-current={active?"page":undefined} onClick={open}><Icon size={16}/>{label}</button>)}</nav>;
 return <aside className="workspace-dock-shell studio-rail">
  <div className="studio-brand"><img src="/favicon.svg" width={36} height={36} alt=""/><span><strong>Spotlight OOH</strong><small>Outdoor media workspace</small></span></div>
  <button ref={trigger} type="button" className="studio-switch-trigger" onClick={open} aria-haspopup="dialog">
   <Search className="studio-switch-search" size={16}/><Menu className="studio-switch-menu" size={18}/>
   <span className="studio-switch-desktop">Switch workspace</span><span className="studio-switch-mobile">{active?.label||"Workspaces"}</span><kbd>Ctrl K</kbd>
  </button>
  <nav className="studio-nav" aria-label="Workspace navigation" onKeyDown={event=>{
   if(!["ArrowUp","ArrowDown","Home","End"].includes(event.key))return;
   const buttons=Array.from(event.currentTarget.querySelectorAll("button"));
   const current=buttons.indexOf(event.target as HTMLButtonElement);if(current<0)return;
   event.preventDefault();
   const next=event.key==="Home"?0:event.key==="End"?buttons.length-1:(current+(event.key==="ArrowDown"?1:-1)+buttons.length)%buttons.length;
   buttons[next]?.focus();
  }}>
   {groups.filter(group=>group.items.length).map(group=><section key={group.label} aria-label={group.label}>
    <p>{group.label}</p>
    {group.items.map(({id,label,icon:Icon,active,open})=><button key={id} type="button" aria-current={active?"page":undefined} onClick={open}><Icon size={17} strokeWidth={1.65}/><span>{label}</span>{active&&<ArrowDownRight className="studio-route-corner" size={14} aria-hidden="true"/>}</button>)}
   </section>)}
  </nav>
  <div className="studio-rail-footer"><span aria-hidden="true"/><small>Campaign operations</small></div>
  <dialog ref={dialog} className="studio-switcher" aria-labelledby="studio-switch-title" onClose={()=>trigger.current?.focus()} onClick={event=>{if(event.target===event.currentTarget)dialog.current?.close();}}>
   <div className="studio-switch-panel">
    <header><h2 id="studio-switch-title">Switch workspace</h2><button type="button" aria-label="Close switcher" onClick={()=>dialog.current?.close()}><X size={18}/></button></header>
    <label className="studio-picker-input"><Search size={18}/><input ref={search} aria-label="Search workspaces" placeholder="Search workspaces" value={query} onChange={event=>{setQuery(event.target.value);setFocusIndex(0);}} onKeyDown={event=>{
     if(event.key==="Enter"&&matches[focusIndex]){event.preventDefault();choose(matches[focusIndex]);}
     if((event.key==="ArrowDown"||event.key==="ArrowUp")&&matches.length){event.preventDefault();setFocusIndex(index=>(index+(event.key==="ArrowDown"?1:-1)+matches.length)%matches.length);}
    }}/></label>
    <div className="studio-switch-results" aria-label="Matching workspaces">
     {matches.map(({id,label,hint,icon:Icon,active,...item},index)=><button className={index===focusIndex?"studio-switch-highlight":undefined} type="button" key={id} onClick={()=>choose({id,label,hint,icon:Icon,active,...item})}><Icon size={18}/><span><strong>{label}</strong><small>{hint}</small></span>{active?<small>Current</small>:<ArrowRight size={16}/>}</button>)}
     {!matches.length&&<p role="status">No workspace matches “{query.trim()}”. Try a different name.</p>}
    </div>
   </div>
  </dialog>
 </aside>;
}
