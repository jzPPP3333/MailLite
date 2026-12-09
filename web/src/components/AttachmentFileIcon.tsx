import React from 'react';
import {
  FileArchive,
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  Image as ImageIcon,
  Paperclip,
} from 'lucide-react';
import { resolveAttachmentChipMeta } from '../utils/attachmentPreview';

interface AttachmentFileIconProps {
  filename?: string | null;
  contentType?: string | null;
  className?: string;
}

/**
 * 紧凑语义化附件图标：
 * - PDF 采用高辨识度红色折角文档徽标（对齐 zcode 参考图中的红色 PDF 小图标）；
 * - 表格/文档/压缩包/媒体/代码各配语义色阶，兼顾亮暗双主题可读性。
 */
export const AttachmentFileIcon: React.FC<AttachmentFileIconProps> = ({
  filename,
  contentType,
  className = 'w-3.5 h-3.5',
}) => {
  const meta = resolveAttachmentChipMeta(filename, contentType);
  const cls = `${className} shrink-0 ${meta.iconColorCls}`;

  switch (meta.tone) {
    case 'pdf':
      return (
        <svg
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className={cls}
        >
          <path
            d="M3.25 2.5A1.25 1.25 0 0 1 4.5 1.25h4.88c.33 0 .65.13.88.37l2.62 2.62c.24.23.37.55.37.88v8.38a1.25 1.25 0 0 1-1.25 1.25h-7.5a1.25 1.25 0 0 1-1.25-1.25v-11Z"
            fill="currentColor"
            fillOpacity="0.16"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
          <path
            d="M9.5 1.5v2.75c0 .41.34.75.75.75H13"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M5.4 10.65c.85-.45 1.95-1.65 2.4-3.15.22.92.85 1.95 1.9 2.45-.95-.08-2.35.12-4.3.7Z"
            stroke="currentColor"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'spreadsheet':
      return <FileSpreadsheet className={cls} />;
    case 'archive':
      return <FileArchive className={cls} />;
    case 'image':
      return <ImageIcon className={cls} />;
    case 'video':
      return <Film className={cls} />;
    case 'audio':
      return <FileAudio className={cls} />;
    case 'document':
      return <FileText className={cls} />;
    case 'code':
      return <FileCode2 className={cls} />;
    default:
      return <Paperclip className={cls} />;
  }
};
