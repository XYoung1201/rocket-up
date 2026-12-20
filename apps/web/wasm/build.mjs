/** 编译计算内核并写成可直接打包的 TypeScript 模块。日常构建使用已提交的产物，不依赖编译器。 */
import asc from 'assemblyscript/asc';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
let binary;
const { error, stderr } = await asc.main(
  ['kernels.ts', '--outFile', 'kernels.wasm', '--runtime', 'stub', '--enable', 'simd', '-O3', '--noAssert', '--converge', '--baseDir', here],
  { writeFile: (name, data) => void (name.endsWith('.wasm') && (binary = data)) },
);
if (error) {
  console.error(stderr.toString());
  throw error;
}
const base64 = Buffer.from(binary).toString('base64');
writeFileSync(
  new URL('../src/wasm/kernels.ts', import.meta.url),
  `/** 由 wasm/build.mjs 从 wasm/kernels.ts 生成，请勿手工修改。 */\nexport const KERNELS =\n  '${base64}';\n`,
);
console.log(`kernels.wasm ${binary.length} 字节`);
