import {
  IconBracesLine,
  IconFileCodeLine,
  IconFileLine,
  IconFilePdf2Line,
  IconFileSettingsLine,
  IconFileTextLine,
  IconFileZipLine,
  IconImageLine,
  IconLockLine,
  IconMarkdownLine,
  IconTerminalBoxLine,
} from '@/components/foundations/icons/icons';
import type { IconComponent } from '../../screens/WorkbenchPanel';

const FILE_ICONS: Array<[RegExp, IconComponent]> = [
  [/\.(tsx?|jsx?|mjs|cjs|rs|go|py|rb|java|kt|swift|c|cc|cpp|h|hpp|cs|php|vue|svelte|css|scss|less|html?|sql|lua|dart|zig)$/i, IconFileCodeLine],
  [/\.(json|jsonc|json5)$/i, IconBracesLine],
  [/(\.(ya?ml|toml|ini|conf|cfg|properties)|^\.env.*|^\.(git|npm|prettier|eslint|editor)[a-z]*rc?$|^\.gitignore$)$/i, IconFileSettingsLine],
  [/\.(lock|lockb)$|^pnpm-lock\.yaml$/i, IconLockLine],
  [/\.mdx?$/i, IconMarkdownLine],
  [/\.(png|jpe?g|gif|svg|webp|ico|avif|bmp|tiff?)$/i, IconImageLine],
  [/\.(sh|bash|zsh|fish|ps1|bat|cmd)$/i, IconTerminalBoxLine],
  [/\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i, IconFileZipLine],
  [/\.pdf$/i, IconFilePdf2Line],
  [/\.(txt|log|csv|tsv|rst)$/i, IconFileTextLine],
];

/** The icon for a file, by its name. */
export function fileIcon(name: string): IconComponent {
  // Lock files first: `pnpm-lock.yaml` would otherwise read as config.
  if (/\.(lock|lockb)$|^pnpm-lock\.yaml$/i.test(name)) return IconLockLine;
  return FILE_ICONS.find(([pattern]) => pattern.test(name))?.[1] ?? IconFileLine;
}
