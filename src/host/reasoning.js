// Provider-supplied text only; never infer reasoning from answers or tool activity.
// Lightweight persistence handle: keeps message._reasoning intact for metadata & logging
// without allocating dead DOM details tree in the quiet natural stream.
export function setReasoning(message, text, {pending=false}={}){
  const truncated=typeof text==='string'&&text.length>64000;
  const value=typeof text==='string'?text.slice(0,64000):'';
  message._reasoning=value;
  // If an obsolete DOM panel exists, clean it up
  const panel=message.querySelector(':scope > .chat-reasoning');
  if(panel) panel.remove();
}
