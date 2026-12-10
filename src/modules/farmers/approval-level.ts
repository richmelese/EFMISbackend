/**
 * SQL expression for a farmer's approval level in the current (or latest) season:
 * the highest approved package in that submission's season, else the state of that demand
 * submission, else "Pending Kebele Review".
 * `farmerId` is the SQL that names the farmer id, for example `'f.id'` or `'$1'`. One rule, shared by the farmer
 * record and the dashboards, so they cannot disagree.
 */
export const approvalLevelSql = (farmerId: string): string => `COALESCE(
  (
    SELECT COALESCE(
      (
        SELECT CASE p.unit_type
          WHEN 'REGION' THEN 'Region Approved'
          WHEN 'ZONE' THEN 'Zone Approved'
          WHEN 'WOREDA' THEN 'Woreda Approved'
        END
        FROM demand_package_members pm
        JOIN demand_packages p ON p.id = pm.package_id AND p.status = 'APPROVED'
        WHERE pm.farmer_id = ${farmerId} AND p.season_id = ds.season_id
        ORDER BY CASE p.unit_type WHEN 'REGION' THEN 3 WHEN 'ZONE' THEN 2 WHEN 'WOREDA' THEN 1 ELSE 0 END DESC
        LIMIT 1
      ),
      CASE ds.status
        WHEN 'KEBELE_APPROVED' THEN 'Kebele Approved'
        WHEN 'REVISION_REQUESTED' THEN 'Returned for Revision'
        WHEN 'REJECTED' THEN 'Rejected by Kebele'
        WHEN 'PARTIALLY_APPROVED' THEN 'Partially Approved • Revision Requested'
        WHEN 'SUBMITTED' THEN 'Pending Kebele Review'
        WHEN 'DRAFT' THEN 'Draft'
        ELSE 'Pending Kebele Review'
      END
    )
    FROM demand_submissions ds
    LEFT JOIN seasons s ON s.id = ds.season_id
    WHERE ds.farmer_id = ${farmerId}
    ORDER BY coalesce(s.is_current, false) DESC, ds.created_at DESC
    LIMIT 1
  ),
  'Pending Kebele Review'
)`;
