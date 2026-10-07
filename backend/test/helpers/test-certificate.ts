import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface TestCertificate {
  key: string;
  cert: string;
  /**
   * Path of the certificate file. A child process started with
   * `NODE_EXTRA_CA_CERTS` set to it trusts servers that present this certificate.
   */
  certFile: string;
}

let cached: TestCertificate | undefined;

/**
 * A self-signed TLS certificate for 127.0.0.1, made fresh for this test run
 * and valid for two days. It lets the local SMTP server speak TLS, so that a
 * real worker process, which refuses to send its password without TLS, can be
 * pointed at it without any test-only switch in the application.
 *
 * Generated with the `openssl` command, because Node can create keys but not
 * certificates. Nothing is committed: a private key in the repository, even a
 * worthless one, is a bad habit and trips secret scanners.
 */
export function testCertificate(): TestCertificate {
  if (cached) return cached;

  const directory = mkdtempSync(join(tmpdir(), 'reachinbox-test-tls-'));
  const keyFile = join(directory, 'key.pem');
  const certFile = join(directory, 'cert.pem');
  try {
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2'],
        ...['-keyout', keyFile, '-out', certFile],
        ...['-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'],
      ],
      { stdio: 'pipe' },
    );
  } catch (error) {
    throw new Error(
      'Could not create a test TLS certificate. These tests need the `openssl` command on the PATH.',
      { cause: error },
    );
  }

  cached = { key: readFileSync(keyFile, 'utf8'), cert: readFileSync(certFile, 'utf8'), certFile };
  return cached;
}
