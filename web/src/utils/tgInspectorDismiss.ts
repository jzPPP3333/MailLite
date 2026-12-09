/**
 * TeleMail 右上角联系人短舱悬浮荚（Popover Pod）自动收起判定纯函数：
 * 1. 聚焦底部回复输入框 / Bot 命令框 / 对话内搜索框，点击已聚焦的输入框，或直接在其中敲字/粘贴（input 事件）时，自动轻盈收起右栏；
 * 2. 在对话区空白处（画布背景或气泡非控件区）轻点时自动收起，严格豁免：
 *    - 右栏自身内部操作（如编辑联系人备注、复制邮箱、切换文件夹）；
 *    - 全部 4 处右栏开关触发按钮 `[data-tg-inspector-toggle="1"]`（交由按钮 onClick 处理，杜绝双触发闪弹）；
 *    - 消息气泡内的非输入类独立交互按钮/链接（复制按钮、链接、排版切换等）；
 *    - 附件预览灯箱、模态对话框与下拉/右键菜单浮层；
 *    - 鼠标拖拽框选邮件正文复制（位移 >= 6px 或存在非空文本选区）。
 */

export interface InspectorPointerDismissInput {
  insideDrawer: boolean;
  insideRoomStage: boolean;
  insideToggleTrigger: boolean;
  insideAvoidedReplyDock?: boolean;
  isTextEntryTarget: boolean;
  insideNonInputInteractiveControl: boolean;
  insideModalOrMenu: boolean;
  hasAttachmentPreviewOpen: boolean;
  pointerTravelPx: number;
  hasActiveTextSelection: boolean;
}

export function shouldAutoDismissInspectorOnPointerUp(
  input: InspectorPointerDismissInput
): boolean {
  if (!input.insideRoomStage) return false;
  if (input.insideDrawer) return false;
  if (input.insideToggleTrigger) return false;
  // 当底部输入岛已向右栏缩短让位（左右并排零遮挡）时，操作输入岛或打字不再误关右栏，支持边看资料边写信
  if (input.insideAvoidedReplyDock) return false;
  if (input.insideModalOrMenu) return false;
  if (input.hasAttachmentPreviewOpen) return false;
  if (input.pointerTravelPx >= 6) return false;
  // 短舱悬停态（输入岛未缩短）或点击舞台其他输入框（如会话内搜索框）时立即收起右栏
  if (input.isTextEntryTarget) return true;
  if (input.insideNonInputInteractiveControl) return false;
  if (input.hasActiveTextSelection) return false;
  return true;
}

export interface InspectorFocusDismissInput {
  insideDrawer: boolean;
  insideRoomStage: boolean;
  insideModalOrMenu: boolean;
  insideAvoidedReplyDock?: boolean;
  isTextEntryTarget: boolean;
}

export function shouldAutoDismissInspectorOnFocusOrInput(
  input: InspectorFocusDismissInput
): boolean {
  if (!input.insideRoomStage) return false;
  if (input.insideDrawer) return false;
  if (input.insideModalOrMenu) return false;
  if (input.insideAvoidedReplyDock) return false;
  return input.isTextEntryTarget;
}

export function isEditableTextEntryElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'file'].includes(
      type
    );
  }
  return (el as HTMLElement).isContentEditable === true;
}
