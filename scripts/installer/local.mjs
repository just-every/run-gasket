import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { localPortability } from '@runeditrun/rer/portability';
import { recoveryPortability } from './recovery.mjs';
import * as model from './ui/seed.mjs';

export { selectLocalState };
const lifecycle = operatorInstaller({
 database: 'foundation', features: model.features,
 async prepare({ root, input, store }) {
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined) return;
  const file = join(root, 'src/branding.json');
  const current = await readFile(file, 'utf8');
  const branding = JSON.parse(current);
  const { content } = JSON.parse(await readFile(join(root, 'src/first-run.json'), 'utf8'));
  // RER carries the old branding contact forward when the company answers omit every contact field.
  const clearContact = branding.contact && content && !['email', 'phone', 'address', 'website'].some(key => content[key]);
  const next = JSON.stringify({
   ...branding,
   name: input.APP_NAME ?? branding.name,
   primaryColor: input.PRIMARY_COLOR ?? branding.primaryColor,
   ...(clearContact ? { contact: {} } : {}),
  }, null, 2) + '\n';
  if (next === current) return;
  await store.step('Saving application branding');
  await writeFile(file, next);
 },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: ['pnpm', ['run', 'verify:app']], deploy: ownerDeploy('deploy.json', lifecycle),
 portability: recoveryPortability(localPortability({ database: 'foundation', policyModule: 'scripts/installer/archive-policy.mjs', transient: ['local runtime caches and logs'] })),
 mailOffSignIn: 'rer signin',
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // The run site (rer build --site, rer deploy --site, RER_SITE): the homepage,
 // /run and the docs from src/site/pages.tsx, written to the ignored dist/site;
 // its domain is in deploy-site.json.
 site: { entry: 'src/site/pages.tsx', output: 'dist/site', declaration: 'deploy-site.json', config: 'vite.site.config.ts' },
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer, and the kept end-to-end email-link test.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'], emailLinkTest: 'tests/email-link.mjs' },
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY'],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, async defaults(root) { const branding = JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')); return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor }; } },
});
