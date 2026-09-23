import { bThread } from './dom.js';

let following=true,lastTop=0,lastMax=0;
function track(beforeUpdate=false){
  const top=bThread.scrollTop;
  const max=bThread.scrollHeight-bThread.clientHeight;
  if(top<lastTop-1)following=false;
  else if(top>lastTop&&(beforeUpdate?lastMax:max)-top<=8)following=true;
  lastTop=top;
  lastMax=max;
}
bThread.addEventListener('scroll',()=>track(),{passive:true});
// Pause before the next network chunk, even before the browser's scroll event.
bThread.addEventListener('wheel',e=>{if(e.deltaY<0)following=false;},{passive:true});
export function followChat(){
  track(true);
  if(!following)return;
  bThread.scrollTop=bThread.scrollHeight;
  lastTop=bThread.scrollTop;
}
export function resetChatScroll(){following=true;lastTop=bThread.scrollTop;lastMax=bThread.scrollHeight-bThread.clientHeight;}
