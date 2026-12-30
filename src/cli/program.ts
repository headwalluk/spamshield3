/**
 * cli/program.ts — the `ss3` command tree. Subcommands are grouped by domain in `commands/`.
 */

import { Command } from 'commander';
import { packageMeta } from '../package-meta.js';
import type { CliContext } from './context.js';
import { registerAccountCommands } from './commands/accounts.js';
import { registerAllowListCommands } from './commands/allow-list.js';
import { registerAsnCommands } from './commands/asns.js';
import { registerBlocklistCommands } from './commands/blocklist.js';
import { registerDbCommands } from './commands/db.js';
import { registerLicenceCommands } from './commands/licences.js';
import { registerLookupCommands } from './commands/lookups.js';
import { registerMessageCommands } from './commands/messages.js';
import { registerMetricsCommands } from './commands/metrics.js';
import { registerNetworkCommands } from './commands/networks.js';
import { registerParityCommands } from './commands/parity.js';
import { registerProvisioningCommands } from './commands/provisioning.js';
import { registerRuleCommands } from './commands/rules.js';
import { registerSiteCommands } from './commands/sites.js';

/** Build the program with every command registered. */
export function buildProgram(context: CliContext): Command {
  const program = new Command();
  program
    .name('ss3')
    .description('SpamShield 3 admin CLI')
    .version(packageMeta.version, '-v, --version', 'output the ss3 version')
    // Commander throws instead of exiting, so output queued for a pipe is never cut off.
    .exitOverride();

  registerDbCommands(context, program);
  registerBlocklistCommands(context, program);
  registerNetworkCommands(context, program);
  registerAsnCommands(context, program);
  registerLicenceCommands(context, program);
  registerAccountCommands(context, program);
  registerSiteCommands(context, program);
  registerProvisioningCommands(context, program);
  registerAllowListCommands(context, program);
  registerLookupCommands(context, program);
  registerMessageCommands(context, program);
  registerMetricsCommands(context, program);
  registerRuleCommands(context, program);
  registerParityCommands(context, program);
  return program;
}
