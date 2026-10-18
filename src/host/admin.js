// admin: host-page module. See docs/host-modules.md for ownership and startup.
/* 单用户版：原「管理员入口」里的成员令牌管理已移除。
   设置菜单的「数据与备份」按钮直接打开备份对话框（protection.js）。 */
import {$} from './dom.js';
import {openBackups} from './protection.js';

export function openAdmin(){ openBackups(); }
export function bindAdmin(){
  const button=$('#adminSettings');
  if(button) button.onclick=openAdmin;
}
