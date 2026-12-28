/** AWS's console pages that setting up S3 copies uses: each opens in the region last used there. */
export const AWS_CONSOLE = {
  cloudFormation: 'https://console.aws.amazon.com/cloudformation/home',
  rolesAnywhere: 'https://console.aws.amazon.com/rolesanywhere/home',
  s3: 'https://console.aws.amazon.com/s3/home',
} as const;

/** The Help page's guide to copying backups to S3, by its section's id. */
export const S3_HELP_ID = 's3-backups';
