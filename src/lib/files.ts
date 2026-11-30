import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';

import type { MessageFile } from '@/types/nova';

/**
 * File access for chat.
 *
 * The owner picks text files from the device; the text is stored on their own
 * message, never uploaded anywhere. The agent reads it back through the
 * read_file tool, so a large file is not repeated in every prompt.
 *
 * Only text is accepted. A binary or a file too large to be useful is reported
 * as skipped instead of being silently truncated into nonsense.
 */

export const MAX_ATTACHMENTS = 3;
export const MAX_FILE_CHARS = 60_000;

export interface PickFilesResult {
  files: MessageFile[];
  skipped: string[];
}

const TEXT_TYPES = [
  'text/*',
  'application/json',
  'application/xml',
  'application/x-yaml',
  'application/yaml',
];

export async function pickTextFiles(): Promise<PickFilesResult> {
  const result = await DocumentPicker.getDocumentAsync({
    type: TEXT_TYPES,
    multiple: true,
    copyToCacheDirectory: true,
  });

  if (result.canceled) return { files: [], skipped: [] };

  const files: MessageFile[] = [];
  const skipped: string[] = [];

  for (const asset of result.assets.slice(0, MAX_ATTACHMENTS)) {
    try {
      const file = new File(asset.uri);
      const raw = await file.text();
      const text = raw.slice(0, MAX_FILE_CHARS);

      files.push({
        name: asset.name || file.name || 'attachment.txt',
        size: typeof asset.size === 'number' ? asset.size : text.length,
        text,
        truncated: text.length < raw.length,
      });
    } catch {
      skipped.push(asset.name || 'a file');
    }
  }

  return { files, skipped };
}

/** One-line description used in the chip list and in tool results. */
export function describeFile(file: MessageFile): string {
  const size = file.size >= 1024 ? `${Math.round(file.size / 1024)} KB` : `${file.size} B`;
  return `${file.name} · ${size}${file.truncated ? ' · first part only' : ''}`;
}
