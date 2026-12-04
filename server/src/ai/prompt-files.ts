import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readPromptFile(file: string, aiDir = __dirname): string {
  try {
    return readFileSync(join(aiDir, 'prompts', file), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  // Nest 按 sourceRoot 复制资源，TypeScript 编译后的模块可能在 dist/src 下。
  return readFileSync(join(aiDir, '..', '..', 'ai', 'prompts', file), 'utf8');
}
