import { MigrationInterface, QueryRunner } from 'typeorm';

/** Dev / pilot: a device flagged "simulated online" gets a server-side heartbeat position at its truck's last location. */
export class GpsDeviceSimulatedOnline1793800011000 implements MigrationInterface {
  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE gps_devices ADD COLUMN IF NOT EXISTS simulated_online BOOLEAN NOT NULL DEFAULT false`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE gps_devices DROP COLUMN IF EXISTS simulated_online`);
  }
}
