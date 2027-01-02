export const STYLE = `
:root{color-scheme:dark;--background:#0f141a;--foreground:#e6ebf0;--card:#161c24;--muted-foreground:#8a96a3;--border:#313b47;--primary:#2dd4bf;--destructive:oklch(0.704 0.191 22.216);--status-attention:oklch(0.8 0.16 80);--space-1:4px;--space-2:8px;--space-3:12px;--space-4:16px;--space-6:24px;--hit:44px}
*{box-sizing:border-box}
body{margin:0;background:var(--background);color:var(--foreground);font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
main{container-type:inline-size;padding:var(--space-4) max(var(--space-4),env(safe-area-inset-right)) var(--space-6) max(var(--space-4),env(safe-area-inset-left))}
h1{font-size:20px;margin:0 0 var(--space-2)}
h2{font-size:16px;margin:var(--space-6) 0 var(--space-2)}
h3{font-size:14px;margin:var(--space-3) 0 var(--space-2)}
p{margin:var(--space-1) 0;max-width:72ch}
ul{margin:var(--space-2) 0;padding-left:var(--space-4)}
.quiet{color:var(--muted-foreground)}
dl{margin:0}
dl div{display:flex;flex-wrap:wrap;gap:0 var(--space-3);padding:var(--space-1) 0;border-bottom:1px solid var(--border)}
dt{width:220px;color:var(--muted-foreground)}
dd{margin:0;flex:1;min-width:200px}
.chips{display:flex;flex-wrap:wrap;gap:var(--space-2);list-style:none;padding:0}
.chips li{border:1px solid var(--border);border-radius:999px;padding:0 var(--space-3)}
summary{cursor:pointer;min-height:var(--hit);padding:11px 0}
.narrow{display:none}
.narrow summary,.long summary{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.long[open] summary{white-space:normal;color:var(--muted-foreground)}
article{background:var(--card);border-left:3px solid var(--border);padding:var(--space-2) var(--space-3);margin-bottom:var(--space-2)}
article h3{margin-top:0}
article.fail{border-left-color:var(--destructive)}
article.unproven{border-left-color:var(--status-attention);border-left-style:dashed}
article.pass{border-left-color:var(--primary)}
.badge{text-transform:uppercase;font-size:12px;border:1px solid currentColor;border-radius:4px;padding:0 var(--space-1);margin-right:var(--space-2);white-space:nowrap}
.fail .badge{color:var(--destructive)}
.unproven .badge{color:var(--status-attention)}
.pass .badge{color:var(--primary)}
.numbers{list-style:none;padding:0;font-variant-numeric:tabular-nums}
.numbers li{padding:var(--space-1) 0;border-top:1px solid var(--border)}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;vertical-align:top;padding:var(--space-1) var(--space-2) var(--space-1) 0;border-bottom:1px solid var(--border)}
th{color:var(--muted-foreground);font-weight:400}
@container (max-width:640px){
.wide{display:none}
.narrow{display:block}
dt{width:100%}
thead{display:none}
tr{display:flex;flex-wrap:wrap;gap:0 var(--space-3);padding:var(--space-2) 0;border-bottom:1px solid var(--border)}
td{border:0;padding:0;min-width:0;max-width:100%}
td:empty{display:none}
td:not(.name):not(.stage)::before{content:attr(data-label) " ";color:var(--muted-foreground)}
}
`;
