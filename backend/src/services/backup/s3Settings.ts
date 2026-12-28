/**
 * The rows of the S3 backup copies in system_settings (s3Backup.ts). Disconnecting empties them
 * (an empty one is unset), and a restore takes them from the running server (restoreCarryOver.ts).
 */
export const S3_SETTINGS = {
  /** The bucket and the three ARNs, as JSON ({@link S3ConfigRequest}). */
  connection: 's3_connection',
  /** This server's certificate for AWS and the authority that issued it, as JSON. */
  certificate: 's3_certificate',
  /** The certificate's private key, sealed (ENCRYPTED_SETTINGS, services/secretRewrap.ts). */
  privateKey: 's3_private_key',
  /** 'false' when new backups aren't copied by themselves. */
  autoCopy: 's3_auto_copy',
  /** How the last copy went, as JSON ({@link S3LastCopy}). */
  lastCopy: 's3_last_copy',
} as const;
