import 'dotenv/config';
import { execSync } from 'child_process';

// Test DB'yi (checkify_test) sıfırdan kurar: drop + create + migrate deploy.
// Lokal `checkify` ve prod DB'ye DOKUNULMAZ. Teardown'da test DB düşürülür.
const base = process.env['DATABASE_URL'] || 'postgresql://postgres:postgres@localhost:5432/checkify';
const testDatabaseUrl = base.replace(/\/checkify(\?|$)/, '/checkify_test$1');

function psqlAdmin(sql: string): void {
  // Test DB'yi yaratmak için base (checkify) bağlantısı üzerinden komut çalıştır.
  execSync(`psql "${base}" -c '${sql}'`, { stdio: 'ignore' });
}

export async function setup(): Promise<void> {
  psqlAdmin('DROP DATABASE IF EXISTS checkify_test');
  psqlAdmin('CREATE DATABASE checkify_test');
  execSync('npx prisma migrate deploy', {
    env: { ...process.env, DATABASE_URL: testDatabaseUrl },
    stdio: 'ignore',
  });
}

export async function teardown(): Promise<void> {
  // Bağlantıları kapat ve test DB'sini düşür.
  try {
    psqlAdmin(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'checkify_test' AND pid <> pg_backend_pid()",
    );
  } catch {
    /* yoksay */
  }
  psqlAdmin('DROP DATABASE IF EXISTS checkify_test');
}
