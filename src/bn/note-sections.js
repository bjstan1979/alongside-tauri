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
    const heading=React.useRef(null);
    React.useEffect(()=>editor.onChange(()=>refresh(n=>n+1)),[editor]);
    React.useEffect(()=>{
      const outer=heading.current?.closest('.bn-block-outer');
      if(!outer)return;
      const focusBody=event=>{
        const target=event.target;
        // Only the section's own chrome/empty space. Native child text selection,
        // media controls, links and the capacity button keep their normal behavior.
        if(event.button!==0 || target.closest('button,a,input,textarea,select') || target.closest('.bn-block-outer')!==outer)return;
        const section=editor.getBlock(initial.id);
        if(!section || !editor.isEditable)return;
        const findInline=blocks=>{for(const b of blocks){if(editor.schema.blockSchema[b.type]?.content==='inline')return b;const nested=findInline(b.children||[]);if(nested)return nested;}};
        let child=findInline(section.children||[]);
        event.preventDefault();
        if(!child){
          // An image-only section still needs somewhere real to type.
          editor.updateBlock(section,{children:[...section.children,{type:'paragraph'}]});
          child=findInline(editor.getBlock(initial.id)?.children||[]);
        }
        if(child){editor.setTextCursorPosition(child,'end');editor.focus();}
      };
      outer.addEventListener('mousedown',focusBody);
      return ()=>outer.removeEventListener('mousedown',focusBody);
    },[editor,initial.id]);
    const block=editor.getBlock(initial.id)||initial;
    const def=Core.NOTE_SECTIONS.find(s=>s.key===block.props.section);
    const usage=Core.sectionUsage(block);
    return h('div',{ref:heading,className:'note-section-heading','data-section':block.props.section,contentEditable:false},
      h('div',null,h('h2',null,def.title),h('p',null,def.purpose)),
      h('button',{type:'button',className:usage.over?'section-capacity over':'section-capacity',title:'调整这个区块的容量（手写超出不会删减）','aria-label':'调整'+def.title+'容量',
        onClick:()=>window.dispatchEvent(new CustomEvent('alongside-section-settings',{detail:{id:block.id}}))},
        usage.count+' / '+block.props.capacity+(block.props.items?' · '+usage.entries+'/'+block.props.items+' 条':''),
        usage.over?h('span',null,'超出建议容量 · 原文已保留'):null));
  },
  toExternalHTML:({block})=>h('h2',null,Core.NOTE_SECTIONS.find(s=>s.key===block.props.section)?.title),
})();
