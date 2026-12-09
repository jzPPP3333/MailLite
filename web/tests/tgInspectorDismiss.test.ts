import assert from 'node:assert/strict';
import {
  isEditableTextEntryElement,
  shouldAutoDismissInspectorOnFocusOrInput,
  shouldAutoDismissInspectorOnPointerUp,
} from '../src/utils/tgInspectorDismiss.ts';

// 1. 轻点对话舞台空白处 -> 自动收起右栏短舱荚
assert.equal(
  shouldAutoDismissInspectorOnPointerUp({
    insideDrawer: false,
    insideRoomStage: true,
    insideToggleTrigger: false,
    isTextEntryTarget: false,
    insideNonInputInteractiveControl: false,
    insideModalOrMenu: false,
    hasAttachmentPreviewOpen: false,
    pointerTravelPx: 1.5,
    hasActiveTextSelection: false,
  }),
  true
);

// 2. 点击已聚焦的底部回复输入框 -> 立即自动收起
assert.equal(
  shouldAutoDismissInspectorOnPointerUp({
    insideDrawer: false,
    insideRoomStage: true,
    insideToggleTrigger: false,
    isTextEntryTarget: true,
    insideNonInputInteractiveControl: false,
    insideModalOrMenu: false,
    hasAttachmentPreviewOpen: false,
    pointerTravelPx: 0,
    hasActiveTextSelection: false,
  }),
  true
);

// 3. 点击顶栏/底栏右栏开关按钮 -> 豁免（防止与按钮 onClick 双触发冲突）
assert.equal(
  shouldAutoDismissInspectorOnPointerUp({
    insideDrawer: false,
    insideRoomStage: true,
    insideToggleTrigger: true,
    isTextEntryTarget: false,
    insideNonInputInteractiveControl: true,
    insideModalOrMenu: false,
    hasAttachmentPreviewOpen: false,
    pointerTravelPx: 0,
    hasActiveTextSelection: false,
  }),
  false
);

// 4. 点击消息内独立交互按钮（如复制验证码） -> 豁免不误关
assert.equal(
  shouldAutoDismissInspectorOnPointerUp({
    insideDrawer: false,
    insideRoomStage: true,
    insideToggleTrigger: false,
    isTextEntryTarget: false,
    insideNonInputInteractiveControl: true,
    insideModalOrMenu: false,
    hasAttachmentPreviewOpen: false,
    pointerTravelPx: 0,
    hasActiveTextSelection: false,
  }),
  false
);

// 5. 在气泡内拖拽框选文字复制 -> 豁免不误关
assert.equal(
  shouldAutoDismissInspectorOnPointerUp({
    insideDrawer: false,
    insideRoomStage: true,
    insideToggleTrigger: false,
    isTextEntryTarget: false,
    insideNonInputInteractiveControl: false,
    insideModalOrMenu: false,
    hasAttachmentPreviewOpen: false,
    pointerTravelPx: 18,
    hasActiveTextSelection: true,
  }),
  false
);

// 6. 聚焦底部回复框或直接敲字输入 -> 自动收起；操作右栏内部备注框 -> 不收起
assert.equal(
  shouldAutoDismissInspectorOnFocusOrInput({
    insideDrawer: false,
    insideRoomStage: true,
    insideModalOrMenu: false,
    isTextEntryTarget: true,
  }),
  true
);

assert.equal(
  shouldAutoDismissInspectorOnFocusOrInput({
    insideDrawer: true,
    insideRoomStage: true,
    insideModalOrMenu: false,
    isTextEntryTarget: true,
  }),
  false
);

// 7. 当底部输入岛已缩短让位（dock-shrink / stage-shrink）时，点击或输入回复框豁免自动关闭，支持边核对右栏资料边写信
assert.equal(
  shouldAutoDismissInspectorOnPointerUp({
    insideDrawer: false,
    insideRoomStage: true,
    insideToggleTrigger: false,
    insideAvoidedReplyDock: true,
    isTextEntryTarget: true,
    insideNonInputInteractiveControl: false,
    insideModalOrMenu: false,
    hasAttachmentPreviewOpen: false,
    pointerTravelPx: 0,
    hasActiveTextSelection: false,
  }),
  false
);

assert.equal(
  shouldAutoDismissInspectorOnFocusOrInput({
    insideDrawer: false,
    insideRoomStage: true,
    insideModalOrMenu: false,
    insideAvoidedReplyDock: true,
    isTextEntryTarget: true,
  }),
  false
);

assert.equal(
  isEditableTextEntryElement({ tagName: 'TEXTAREA' } as unknown as Element),
  true
);
assert.equal(
  isEditableTextEntryElement({
    tagName: 'INPUT',
    type: 'file',
  } as unknown as Element),
  false
);

console.log('tgInspectorDismiss tests passed');
