// Test cases for .semgrep/rules/odata.yaml (semgrep --test).
import { odata } from '@azure/data-tables';

function queries(t, pk, cutoff, filter) {
  // ok: odata-filter-string-building
  t.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${pk} and day lt ${cutoff}` } });
  // ok: odata-filter-string-building
  t.listEntities({ queryOptions: { filter: "PartitionKey eq 'escape'" } });
  // ruleid: odata-filter-string-building
  t.listEntities({ queryOptions: { filter: `PartitionKey eq '${pk}'` } });
  // ruleid: odata-filter-string-building
  t.listEntities({ queryOptions: { filter: "PartitionKey eq '" + pk + "'" } });
  // ruleid: odata-filter-string-building
  const f = `RowKey lt '${cutoff}'`;
  // ruleid: odata-filter-from-variable
  t.listEntities({ queryOptions: { filter } });
}
