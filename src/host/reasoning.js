// Provider-supplied text only; never infer reasoning from answers or tool activity.
export function setReasoning(message, text, {pending=false}={}){
  const truncated=typeof text==='string'&&text.length>64000;   // 先量原文再截：恰好 64000 字的完整思考不再被误标“仅保留”
  const value=typeof text==='string'?text.slice(0,64000):'';
  message._reasoning=value;
  let panel=message.querySelector(':scope > .chat-reasoning');
  if(!value.trim()){panel?.remove();return;}
  if(!panel){
    panel=document.createElement('details');panel.className='chat-reasoning';
    const summary=document.createElement('summary');
    const note=document.createElement('p');note.className='reasoning-note';
    note.textContent='模型提供的思考内容或摘要，不代表完整的内部过程。';
    const body=document.createElement('div');body.className='reasoning-text';
    panel.append(summary,note,body);message.prepend(panel);
    panel.addEventListener('toggle',()=>{summary.textContent=panel.open?'收起思考':panel.dataset.pending==='true'?'思考中…':'查看思考';});
  }
  panel.dataset.pending=String(pending);
  panel.querySelector('summary').textContent=panel.open?'收起思考':pending?'思考中…':'查看思考';
  panel.querySelector('.reasoning-text').textContent=value+(truncated?'\n（思考内容较长，仅保留前 64000 字符）':'');
}
