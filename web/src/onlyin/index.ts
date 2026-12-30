/**
 * MailLite OnlyIn 纯收件专属前端扩展层（web/src/onlyin/）
 *
 * 三层代码边界约定：
 * - A 共享底座层：三栏与 /tg 对话视图渲染、搜索过滤、离线 SVG 品牌图标、附件预览等公共能力直接写在主组件层，双端共享；
 * - B OnlyIn 专属层（本目录）：高密度接码聚合看板、纯只读极简快捷键与只读工作台视图集中放置于此，公共层仅保留薄挂载点；
 * - C Full 专属层：写信弹窗、草稿存储、在线翻译与外部推送面板，在 VITE_EDITION=lite 构建时由打包器静态剔除。
 */
export const ONLYIN_TRACK_TAG_PREFIX = 'onlyin-';
