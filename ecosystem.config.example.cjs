/**
 * ecosystem.config.example.cjs — PM2 config. Copy to `ecosystem.config.cjs` and adjust: see
 * `docs/deployment.md`. Settings come from `.env`, not from here.
 * PM2 runs the file as a script unless its name contains `.config.`.
 */
module.exports = {
  apps: [
    {
      name: 'spamshield3',
      script: './dist/server.js',

      // Workers share the one SS3_PORT. Each holds its own rule set in RAM and
      // offsets its reloads by NODE_APP_INSTANCE (see docs/rule-lookups.md).
      instances: 4,
      exec_mode: 'cluster',

      cwd: './',

      // Logs go to PM2's default, ~/.pm2/logs/spamshield3-{out,error}.log.
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,

      autorestart: true,
      watch: false,
      max_memory_restart: '500M',

      // `pm2 reload` replaces workers one at a time, each once the new one is
      // listening; the 3 s default is too tight for a boot that loads every rule.
      listen_timeout: 15000,
      kill_timeout: 5000,
    },
  ],
};
