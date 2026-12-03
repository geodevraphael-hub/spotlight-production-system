/** An abstract survey diagram, not an illustration of a real project or account. */
export default function FieldMapArt(){
 return <aside className="studio-auth-art" aria-hidden="true">
  <svg viewBox="0 0 720 650" preserveAspectRatio="xMidYMid slice" focusable="false">
   <defs><pattern id="spotlight-survey-grid" width="40" height="40" patternUnits="userSpaceOnUse">
    <path d="M40 0H0V40" fill="none" stroke="#6a8d86" strokeOpacity=".2"/>
   </pattern></defs>
   <rect width="720" height="650" fill="url(#spotlight-survey-grid)"/>
   <g fill="none" stroke="#617f7a" strokeWidth="1.5" opacity=".55">
    <path d="M-60 390 114 302 263 302 395 222 524 222 759 92M-40 420 121 338 278 338 407 257 534 257 754 137"/>
    <path d="M92 -60v180l68 80v169l108 110v171M290 -30v155l58 70v157l-25 102v226M532 -20v163l58 65v240L487 566v134M700 195 620 274v110l122 144"/>
    <path d="M-30 140h152l98-57h230l170 92h131M-30 532h164l128-72h153l207 93h119"/>
    <path d="m50 55 44 45m-72 58 63 65m409 189 42 41m-73-56 37 36m56 29 63 65" strokeDasharray="4 6"/>
   </g>
   <path d="M-10 396 118 320H271L401 240H529L741 123" fill="none" stroke="#9bd9be" strokeWidth="3"/>
   {[[118,320],[401,240],[600,201]].map(([x,y],i)=><g transform={`translate(${x} ${y})`} key={x}>
    <circle r="20" fill="#243e3a" stroke="#9bd9be" strokeOpacity=".55"/>
    <rect x="-10" y="-7" width="20" height="12" rx="2" fill="#9bd9be"/>
    <path d="M0 6v5m-6 2H6" fill="none" stroke="#9bd9be" strokeWidth="1.5"/>
    <text x="28" y="5" fontSize="13" fill="#b8d9cc">P-0{i+1}</text>
   </g>)}
   <path d="M620 68v-22m-6 8 6-8 6 8" fill="none" stroke="#a2b8b1" strokeWidth="1.5"/>
   <text x="616" y="35" fill="#a2b8b1" fontSize="14">N</text>
  </svg>
  <div><span>Outdoor media operations</span><strong>From site to street.</strong><p>Find the right locations, keep campaigns on schedule, and document what went live.</p></div>
 </aside>;
}
