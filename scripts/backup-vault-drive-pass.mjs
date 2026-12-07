// Supplies the Drive configuration password to `rclone --password-command`
// during enrollment; the value only ever lives in the runner process environment.
if(!process.env.BRANCHLINE_DRIVE_CONFIG_PASS){process.exitCode=1;}else process.stdout.write(process.env.BRANCHLINE_DRIVE_CONFIG_PASS);
