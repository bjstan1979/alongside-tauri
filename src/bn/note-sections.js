import React from 'react';
import {createReactBlockSpec} from '@blocknote/react';
import Core from '../../alongside-core.js';
const h=React.createElement;
export const noteSectionSpec = createReactBlockSpec({
  type:'noteSection', content:'none',
  propSchema:{section:{default:'thoughts'},capacity:{default:600},items:{default:0},itemCapacity:{default:0}},
},{
  render:({block:initial,editor})=>{
    const [,refresh]=React.useState(0);
    React.useEffect(()=>editor.onChange(()=>refresh(n=>n+1)),[editor]);
    const block=editor.getBlock(initial.id)||initial;
    const def=Core.NOTE_SECTIONS.find(s=>s.key===block.props.section);
    const usage=Core.sectionUsage(block);
    return h('div',{className:'note-section-heading','data-section':block.props.section,contentEditable:false},
      h('div',null,h('h2',null,def.title),h('p',null,def.purpose)),
      h('button',{type:'button',className:usage.over?'section-capacity over':'section-capacity',title:'调整这个区块的容量（手写超出不会删减）','aria-label':'调整'+def.title+'容量',
        onClick:()=>window.dispatchEvent(new CustomEvent('alongside-section-settings',{detail:{id:block.id}}))},
        usage.count+' / '+block.props.capacity+(block.props.items?' · '+usage.entries+'/'+block.props.items+' 条':''),
        usage.over?h('span',null,'超出建议容量 · 原文已保留'):null));
  },
  toExternalHTML:({block})=>h('h2',null,Core.NOTE_SECTIONS.find(s=>s.key===block.props.section)?.title),
})();
