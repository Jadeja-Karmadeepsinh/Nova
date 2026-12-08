import { Template, defaultBuildLogger } from 'e2b';
import { template as nextJSTemplate } from './template';
import dotenv from 'dotenv';

dotenv.config();

async function main() {
  console.log('Building Nova0 template on SandBase...');

  await Template.build(nextJSTemplate, 'nova0-build', {
    cpuCount: 4,
    memoryMB: 4096,
    onBuildLogs: defaultBuildLogger(),
  });

  console.log('Nova0 template built successfully on SandBase!');
}

main().catch((error) => {
  console.error('Template build failed:', error);
  process.exit(1);
});
