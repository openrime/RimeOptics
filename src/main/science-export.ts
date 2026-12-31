import { assertPlotShape } from '../shared/science-shapes'
import { mtfPaths } from '../shared/sensor'
const escape = (v: unknown) => String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!))
export function analysisSvg(answer: any) {
  if(answer.request?.kind!=='sensor-imaging') throw new Error('SVG export requires sensor-imaging MTF.')
  assertPlotShape('sensor-imaging', answer.data)
  const series=mtfPaths(answer.data), maxFrequency=Math.max(1,...series.flatMap(s=>s.points.map(p=>p.x))), colors=['#126b98','#a44618','#5b449c','#237544']
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 760 ${340+series.length*18}"><rect width="100%" height="100%" fill="white"/><g font-family="sans-serif" font-size="12" fill="#182534"><text x="20" y="22">MTF · certified native values only · cycles/mm</text><path d="M50 35V235H690" stroke="#182534" fill="none"/><text x="25" y="40">1</text><text x="25" y="235">0</text>${[0,.25,.5,.75,1].map(t=>`<text x="${50+t*620}" y="252" text-anchor="middle">${(t*maxFrequency).toFixed(1)}</text>`).join('')}${series.map((s,i)=>s.path.map((p,j)=>p?`<circle cx="${p.split(',')[0]}" cy="${p.split(',')[1]}" r="3" fill="${colors[i%4]}"/>${j&&s.path[j-1]?`<path d="M${s.path[j-1]} L${p}" stroke="${colors[i%4]}" ${i%2?'stroke-dasharray="5 3"':''} fill="none"/>`:''}`:'').join('')).join('')}${series.map((s,i)=>`<text x="20" y="${280+i*18}" fill="${colors[i%4]}">${escape(s.label)}</text>`).join('')}<text x="20" y="${300+series.length*18}">${escape(answer.analysisId)} · input ${escape(answer.inputSha256)}</text><metadata>${escape(JSON.stringify({request:answer.settings,environment:answer.environment,validity:answer.data}))}</metadata></g></svg>`
}
