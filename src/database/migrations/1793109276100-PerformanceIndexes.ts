import { MigrationInterface, QueryRunner } from "typeorm";

export class PerformanceIndexes1793109276100 implements MigrationInterface {
    name = 'PerformanceIndexes1793109276100'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE INDEX "IDX_farmers_woreda_id" ON "farmers" ("woreda_id")`);
        await queryRunner.query(`CREATE INDEX "IDX_farmers_zone_id" ON "farmers" ("zone_id")`);

        await queryRunner.query(`CREATE INDEX "IDX_kebeles_woreda_id" ON "kebeles" ("woreda_id")`);
        await queryRunner.query(`CREATE INDEX "IDX_woredas_zone_id" ON "woredas" ("zone_id")`);
        await queryRunner.query(`CREATE INDEX "IDX_zones_region_id" ON "zones" ("region_id")`);

        await queryRunner.query(`CREATE INDEX "IDX_shipments_origin_warehouse_id" ON "shipments" ("origin_warehouse_id")`);
        await queryRunner.query(`CREATE INDEX "IDX_shipments_destination_warehouse_id" ON "shipments" ("destination_warehouse_id")`);

        await queryRunner.query(`CREATE INDEX "IDX_trucks_operational_status" ON "trucks" ("operational_status")`);
        await queryRunner.query(`CREATE INDEX "IDX_trucks_availability_status" ON "trucks" ("availability_status")`);
        await queryRunner.query(`CREATE INDEX "IDX_trucks_vehicle_type_id" ON "trucks" ("vehicle_type_id")`);

        await queryRunner.query(`CREATE INDEX "IDX_audit_log_user_id" ON "audit_log" ("user_id")`);

        await queryRunner.query(`CREATE INDEX "IDX_inventory_transactions_created_at" ON "inventory_transactions" ("created_at")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "public"."IDX_inventory_transactions_created_at"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_audit_log_user_id"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_trucks_vehicle_type_id"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_trucks_availability_status"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_trucks_operational_status"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_shipments_destination_warehouse_id"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_shipments_origin_warehouse_id"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_zones_region_id"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_woredas_zone_id"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_kebeles_woreda_id"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_farmers_zone_id"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_farmers_woreda_id"`);
    }

}
