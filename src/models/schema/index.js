import { readFile } from 'node:fs/promises';

const schemaFiles = [
  new URL('../../../migrations/001_core.sql', import.meta.url),
  new URL('../../../migrations/002_monitor_evaluations.sql', import.meta.url)
];
const DEFAULT_SCHEMA = 'dbo';
const SQL_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

const coreTables = Object.freeze({
  bot_conversation_state: {
    columns: {
      conversation_id: { type: 'nvarchar', maxLength: 256, nullable: false },
      state_json: { type: 'nvarchar', maxLength: -1, nullable: false },
      updated_at: { type: 'datetime2', scale: 3, nullable: false }
    },
    primaryKey: ['conversation_id'],
    indexes: {
      idx_bot_state_updated: ['updated_at']
    },
    jsonColumn: 'state_json'
  },
  bot_monitor_sessions: {
    columns: {
      session_id: { type: 'nvarchar', maxLength: 510, nullable: false },
      ticket_id: { type: 'nvarchar', maxLength: 64, nullable: false },
      session_started_at: { type: 'datetime2', scale: 3, nullable: false },
      last_customer_at: { type: 'datetime2', scale: 3, nullable: false },
      record_external_id: { type: 'nvarchar', maxLength: 510, nullable: false },
      evaluated_at: { type: 'datetime2', scale: 3, nullable: false }
    },
    primaryKey: ['session_id'],
    indexes: {
      idx_bot_monitor_ticket: ['ticket_id']
    }
  }
});

const monitoringEvaluations = {
  columns: {
    session_id: { type: 'nvarchar', maxLength: 510, nullable: false },
    session_number: { type: 'int', nullable: false },
    ticket_subject: { type: 'nvarchar', maxLength: 2048, nullable: false },
    ticket_created_at: { type: 'datetime2', scale: 3, nullable: true },
    ticket_requester_id: { type: 'nvarchar', maxLength: 256, nullable: true },
    first_message_id: { type: 'nvarchar', maxLength: 256, nullable: false },
    last_message_at: { type: 'datetime2', scale: 3, nullable: false },
    message_count: { type: 'int', nullable: false },
    evaluation_due_at: { type: 'datetime2', scale: 3, nullable: false },
    report_date: { type: 'date', nullable: false },
    csat_score: { type: 'varchar', maxLength: 32, nullable: false },
    reason: { type: 'nvarchar', maxLength: 8000, nullable: false },
    monitoring_status: { type: 'varchar', maxLength: 16, nullable: false },
    confidence: { type: 'varchar', maxLength: 8, nullable: true },
    human_required: { type: 'bit', nullable: true },
    follow_up_required: { type: 'bit', nullable: true },
    key_issue: { type: 'nvarchar', maxLength: 2048, nullable: true },
    updated_at: { type: 'datetime2', scale: 3, nullable: false },
    issue_type: { type: 'varchar', maxLength: 32, nullable: true },
    intent_id: { type: 'char', maxLength: 64, nullable: true },
    intent_classified_at: { type: 'datetime2', scale: 3, nullable: true }
  },
  primaryKey: ['session_id'],
  indexes: {
    idx_bot_monitor_report: ['report_date', 'updated_at', 'session_id']
  },
  requiredChecks: [
    'CK_bot_monitor_evaluations_score',
    'CK_bot_monitor_evaluations_status',
    'CK_bot_monitor_evaluations_confidence',
    'CK_bot_monitor_evaluations_counts',
    'CK_bot_monitor_evaluations_issue_type'
  ],
  foreignKey: {
    name: 'FK_bot_monitor_evaluations_session',
    column: 'session_id',
    table: 'bot_monitor_sessions'
  },
  foreignKeys: [
    { name: 'FK_bot_monitor_evaluations_intent', column: 'intent_id', table: 'bot_monitor_intents', referencedColumn: 'intent_id' }
  ]
};
const monitoringIntents = {
  columns: {
    intent_id: { type: 'char', maxLength: 64, nullable: false },
    name: { type: 'nvarchar', maxLength: 480, nullable: false },
    product: { type: 'nvarchar', maxLength: 320, nullable: true },
    description: { type: 'nvarchar', maxLength: 2000, nullable: false },
    created_at: { type: 'datetime2', scale: 3, nullable: false }
  },
  primaryKey: ['intent_id'],
  indexes: {}
};
const conversationHandoffs = {
  columns: {
    conversation_id: { type: 'nvarchar', maxLength: 256, nullable: false },
    web_user_id: { type: 'nvarchar', maxLength: 256, nullable: false },
    attempt_id: { type: 'char', maxLength: 36, nullable: false },
    status: { type: 'varchar', maxLength: 24, nullable: false },
    offer_message_id: { type: 'nvarchar', maxLength: 256, nullable: true },
    form_message_id: { type: 'nvarchar', maxLength: 256, nullable: true },
    data_json: { type: 'nvarchar', maxLength: -1, nullable: false },
    revision: { type: 'int', nullable: false },
    created_at: { type: 'datetime2', scale: 3, nullable: false },
    updated_at: { type: 'datetime2', scale: 3, nullable: false }
  },
  primaryKey: ['conversation_id', 'web_user_id'],
  indexes: { idx_bot_handoff_updated: ['updated_at'] },
  jsonColumn: 'data_json',
  requiredChecks: ['CK_bot_conversation_handoffs_status', 'CK_bot_conversation_handoffs_revision']
};
const handoffTransfers = {
  columns: {
    attempt_id: { type: 'char', maxLength: 36, nullable: false },
    conversation_id: { type: 'nvarchar', maxLength: 256, nullable: false },
    web_user_id: { type: 'nvarchar', maxLength: 256, nullable: false },
    source_message_id: { type: 'nvarchar', maxLength: 256, nullable: true },
    form_message_id: { type: 'nvarchar', maxLength: 256, nullable: true },
    transfer_started_at: { type: 'datetime2', scale: 3, nullable: false },
    confirmed_at: { type: 'datetime2', scale: 3, nullable: false },
    support_mode: { type: 'varchar', maxLength: 16, nullable: false }
  },
  primaryKey: ['attempt_id'],
  indexes: { idx_bot_handoff_source: ['source_message_id'], idx_bot_handoff_form: ['form_message_id'] },
  requiredChecks: ['CK_bot_handoff_transfers_mode', 'CK_bot_handoff_transfers_message']
};
const messagingTables = {
  bot_webhook_inbox: {
    columns: {
      sequence_id: { type: 'bigint', nullable: false, identity: true },
      event_id: { type: 'char', maxLength: 64, nullable: false },
      conversation_id: { type: 'nvarchar', maxLength: 256, nullable: false },
      event_type: { type: 'varchar', maxLength: 32, nullable: false },
      payload_json: { type: 'nvarchar', maxLength: -1, nullable: true },
      status: { type: 'varchar', maxLength: 24, nullable: false },
      attempts: { type: 'int', nullable: false },
      available_at: { type: 'datetime2', scale: 3, nullable: false },
      lease_until: { type: 'datetime2', scale: 3, nullable: true },
      locked_by: { type: 'nvarchar', maxLength: 256, nullable: true },
      delivery_started: { type: 'bit', nullable: false },
      created_at: { type: 'datetime2', scale: 3, nullable: false },
      completed_at: { type: 'datetime2', scale: 3, nullable: true }
    },
    primaryKey: ['event_id'],
    indexes: {
      idx_bot_inbox_ready: ['status', 'sequence_id'],
      idx_bot_inbox_conversation: ['conversation_id', 'sequence_id'],
      idx_bot_inbox_completed: ['completed_at']
    },
    requiredChecks: ['CK_bot_webhook_inbox_status', 'CK_bot_webhook_inbox_lease']
  },
  bot_message_link_deliveries: {
    columns: {
      message_id: { type: 'nvarchar', maxLength: 256, nullable: false },
      links_json: { type: 'nvarchar', maxLength: -1, nullable: false },
      created_at: { type: 'datetime2', scale: 3, nullable: false }
    },
    primaryKey: ['message_id'],
    indexes: {},
    jsonColumn: 'links_json'
  }
};
const tableDefinitions = Object.freeze({
  ...coreTables,
  bot_monitor_evaluations: monitoringEvaluations,
  bot_monitor_intents: monitoringIntents,
  bot_conversation_handoffs: conversationHandoffs,
  bot_handoff_transfers: handoffTransfers,
  ...messagingTables
});
const coreTableNames = Object.freeze([...Object.keys(coreTables), 'bot_monitor_evaluations']);

function schemaError(code, message) {
  const error = new Error(message);
  error.code = code;

  return error;
}

/**
 * Validate the configured SQL schema name and apply the existing dbo default.
 * @param {string} schemaName - Validated SQL schema name.
 * @returns {string} The validated SQL identifier; throws for an unsafe name.
 */
export function databaseSchema(schemaName = process.env.DB_SCHEMA) {
  const value = schemaName?.trim() || DEFAULT_SCHEMA;

  if (!SQL_IDENTIFIER.test(value)) {
    throw schemaError('SQLSERVER_INVALID_SCHEMA', 'DB_SCHEMA must be a SQL identifier containing only letters, numbers, and underscores');
  }

  return value;
}

/**
 * Validate the optional table prefix used to separate testing storage from production.
 * @param {string} prefix - DB_TABLE_PREFIX; empty keeps the existing production table names.
 * @returns {string} A safe prefix of at most 32 characters, such as test_.
 */
export function databaseTablePrefix(prefix = process.env.DB_TABLE_PREFIX) {
  const value = prefix?.trim() || '';
  if (value && !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(value)) {
    throw schemaError(
      'SQLSERVER_INVALID_TABLE_PREFIX',
      'DB_TABLE_PREFIX must contain only letters, numbers, and underscores, up to 32 characters'
    );
  }
  return value;
}

function databaseObjectName(name) {
  return `${databaseTablePrefix()}${name}`;
}

/**
 * Identify the database, schema and optional table prefix for explicit maintenance commands.
 * @param {string} databaseName - Configured SQL database name.
 * @returns {string} Confirmation target; prefixed tables use Database.schema:test_.
 */
export function databaseTarget(databaseName) {
  const prefix = databaseTablePrefix();
  return `${databaseName}.${databaseSchema()}${prefix ? `:${prefix}` : ''}`;
}

/**
 * Qualify an approved application table with the validated schema and configured table prefix.
 * @param {string} tableName - Application-owned SQL table name.
 * @param {string} schemaName - Validated SQL schema name.
 * @returns {string} The bracketed table name; throws for tables outside the application boundary.
 */
export function sqlTable(tableName, schemaName = process.env.DB_SCHEMA) {
  if (!Object.hasOwn(tableDefinitions, tableName)) {
    throw schemaError('SQLSERVER_TABLE_NOT_ALLOWED', `Table is outside the application schema boundary: ${tableName}`);
  }

  return `[${databaseSchema(schemaName)}].[${databaseObjectName(tableName)}]`;
}

async function query(db, sql, parameters = {}) {
  const request = db.request();

  for (const [name, value] of Object.entries(parameters)) {
    request.input(name, value);
  }

  return request.query(sql);
}

async function schemaExists(db, schemaName) {
  const result = await query(db, 'SELECT SCHEMA_ID(@schemaName) AS schema_id;', { schemaName });

  return result.recordset?.[0]?.schema_id != null;
}

/**
 * Read SQL metadata to check whether an application table exists in the requested schema.
 * @param {Object} db - SQL connection pool.
 * @param {string} schemaName - Validated SQL schema name.
 * @param {string} tableName - Application-owned SQL table name.
 * @returns {Promise<boolean>} Whether the requested table exists.
 */
async function tableExists(db, schemaName, tableName) {
  const result = await query(
    db,
    `SELECT tables.object_id
       FROM sys.tables AS tables
       INNER JOIN sys.schemas AS schemas
         ON schemas.schema_id = tables.schema_id
      WHERE schemas.name = @schemaName
        AND tables.name = @tableName;`,
    { schemaName, tableName: databaseObjectName(tableName) }
  );

  return result.recordset?.length > 0;
}

/**
 * Read ordered column definitions from SQL Server metadata for schema validation.
 * @param {Object} db - SQL connection pool.
 * @param {string} schemaName - Validated SQL schema name.
 * @param {string} tableName - Application-owned SQL table name.
 * @returns {Promise<Array<Object>>} Column names, types, sizes, and nullability.
 */
async function readColumns(db, schemaName, tableName) {
  const result = await query(
    db,
    `SELECT columns.name AS column_name,
            types.name AS data_type,
            columns.max_length,
            columns.scale,
            columns.is_nullable,
            columns.is_identity,
            columns.is_computed
       FROM sys.columns AS columns
       INNER JOIN sys.types AS types
         ON types.user_type_id = columns.user_type_id
       INNER JOIN sys.tables AS tables
         ON tables.object_id = columns.object_id
       INNER JOIN sys.schemas AS schemas
         ON schemas.schema_id = tables.schema_id
      WHERE schemas.name = @schemaName
        AND tables.name = @tableName
      ORDER BY columns.column_id;`,
    { schemaName, tableName: databaseObjectName(tableName) }
  );

  return result.recordset ?? [];
}

/**
 * Read SQL index keys and flags used to verify the application table contract.
 * @param {Object} db - SQL connection pool.
 * @param {string} schemaName - Validated SQL schema name.
 * @param {string} tableName - Application-owned SQL table name.
 * @returns {Promise<Array<Object>>} Index metadata ordered by index and key position.
 */
async function readIndexes(db, schemaName, tableName) {
  const result = await query(
    db,
    `SELECT indexes.name AS index_name,
            indexes.is_primary_key,
            indexes.is_unique,
            indexes.is_disabled,
            indexes.has_filter,
            index_columns.key_ordinal,
            index_columns.is_included_column,
            columns.name AS column_name
       FROM sys.indexes AS indexes
       INNER JOIN sys.index_columns AS index_columns
         ON index_columns.object_id = indexes.object_id
        AND index_columns.index_id = indexes.index_id
       INNER JOIN sys.columns AS columns
         ON columns.object_id = index_columns.object_id
        AND columns.column_id = index_columns.column_id
       INNER JOIN sys.tables AS tables
         ON tables.object_id = indexes.object_id
       INNER JOIN sys.schemas AS schemas
         ON schemas.schema_id = tables.schema_id
      WHERE schemas.name = @schemaName
        AND tables.name = @tableName
        AND indexes.is_hypothetical = 0
      ORDER BY indexes.index_id, index_columns.key_ordinal;`,
    { schemaName, tableName: databaseObjectName(tableName) }
  );

  return result.recordset ?? [];
}

/**
 * Read enabled and trusted check-constraint metadata for an application table.
 * @param {Object} db - SQL connection pool.
 * @param {string} schemaName - Validated SQL schema name.
 * @param {string} tableName - Application-owned SQL table name.
 * @returns {Promise<Array<Object>>} Constraint names, definitions, and trust flags.
 */
async function readChecks(db, schemaName, tableName) {
  const result = await query(
    db,
    `SELECT checks.name AS constraint_name,
            checks.definition,
            checks.is_disabled,
            checks.is_not_trusted
       FROM sys.check_constraints AS checks
       INNER JOIN sys.tables AS tables
         ON tables.object_id = checks.parent_object_id
       INNER JOIN sys.schemas AS schemas
         ON schemas.schema_id = tables.schema_id
      WHERE schemas.name = @schemaName
        AND tables.name = @tableName;`,
    { schemaName, tableName: databaseObjectName(tableName) }
  );

  return result.recordset ?? [];
}

function booleanValue(value) {
  return value === true || value === 1;
}

function sameColumnList(actual, expected) {
  return actual.length === expected.length && actual.every((column, index) => column === expected[index]);
}

function indexColumns(indexRows, predicate) {
  return indexRows
    .filter(row => predicate(row) && !booleanValue(row.is_included_column))
    .sort((left, right) => Number(left.key_ordinal) - Number(right.key_ordinal))
    .map(row => row.column_name);
}

/**
 * Compare actual SQL columns with the expected order, types, sizes, and nullability.
 * @param {string} tableName - Application-owned SQL table name.
 * @param {Array<Object>} columns - Actual column metadata.
 * @param {Object} expectedColumns - Expected column definitions.
 * @returns {string|undefined} The first mismatch description, or undefined when the columns match.
 */
function describeColumnMismatch(tableName, columns, expectedColumns) {
  const expectedNames = Object.keys(expectedColumns);
  const actualNames = columns.map(column => column.column_name);

  if (!sameColumnList(actualNames, expectedNames)) {
    return `${tableName} columns are ${actualNames.join(', ') || 'missing'}; expected ${expectedNames.join(', ')}`;
  }

  for (const column of columns) {
    const expected = expectedColumns[column.column_name];
    const actualType = String(column.data_type).toLowerCase();

    if (actualType !== expected.type) {
      return `${tableName}.${column.column_name} has type ${actualType}; expected ${expected.type}`;
    }
    if (expected.maxLength != null && Number(column.max_length) !== expected.maxLength) {
      return `${tableName}.${column.column_name} has max_length ${column.max_length}; expected ${expected.maxLength}`;
    }
    if (expected.scale != null && Number(column.scale) !== expected.scale) {
      return `${tableName}.${column.column_name} has scale ${column.scale}; expected ${expected.scale}`;
    }
    if (booleanValue(column.is_nullable) !== expected.nullable) {
      return `${tableName}.${column.column_name} has unexpected nullability`;
    }
    if (booleanValue(column.is_identity) !== Boolean(expected.identity) || booleanValue(column.is_computed)) {
      return `${tableName}.${column.column_name} has unexpected identity or computed column settings`;
    }
  }

  return undefined;
}

/**
 * Compare primary and required index keys with the expected table contract.
 * @param {string} tableName - Application-owned SQL table name.
 * @param {Array<Object>} indexes - Actual index metadata.
 * @param {Object} expected - Expected schema contract.
 * @returns {string|undefined} The first index mismatch, or undefined when the indexes match.
 */
function describeIndexMismatch(tableName, indexes, expected) {
  const primaryRows = indexes.filter(row => booleanValue(row.is_primary_key));
  const primaryKey = indexColumns(primaryRows, () => true);
  if (
    !sameColumnList(primaryKey, expected.primaryKey) ||
    primaryRows.some(row => booleanValue(row.is_disabled) || booleanValue(row.has_filter))
  ) {
    return `${tableName} must have primary key (${expected.primaryKey.join(', ')})`;
  }

  for (const [indexName, expectedColumns] of Object.entries(expected.indexes)) {
    const matchingRows = indexes.filter(row => row.index_name === databaseObjectName(indexName));
    const columns = indexColumns(matchingRows, () => true);
    if (
      !sameColumnList(columns, expectedColumns) ||
      matchingRows.some(row => booleanValue(row.is_disabled) || booleanValue(row.has_filter))
    ) {
      return `${tableName}.${indexName} must index (${expectedColumns.join(', ')})`;
    }
  }

  return undefined;
}

/**
 * Require the enabled and trusted JSON constraint on stored conversation state.
 * @param {string} tableName - Application-owned SQL table name.
 * @param {Array<Object>} checks - Actual constraint metadata.
 * @param {string} jsonColumn - State column requiring a trusted JSON check.
 * @returns {string|undefined} The JSON-constraint mismatch, or undefined when it is valid.
 */
function describeCheckMismatch(tableName, checks, jsonColumn) {
  if (!jsonColumn) {
    return undefined;
  }

  const expectedName = databaseObjectName(`CK_${tableName}_${jsonColumn}`);
  const jsonCheck = checks.find(check => check.constraint_name === expectedName);
  const definition = String(jsonCheck?.definition ?? '').replace(/\s/g, '');
  const expectedExpression = new RegExp(`^\\(*ISJSON\\(\\[?${jsonColumn}\\]?\\)=\\(?1\\)?\\)*$`, 'i');

  if (!jsonCheck || booleanValue(jsonCheck.is_disabled) || booleanValue(jsonCheck.is_not_trusted) || !expectedExpression.test(definition)) {
    return `${tableName}.${jsonColumn} must have an enabled, trusted ISJSON check`;
  }

  return undefined;
}

/**
 * Validate table columns, indexes, checks, and any required session foreign key.
 * @param {Object} db - SQL connection pool.
 * @param {string} schemaName - Validated SQL schema name.
 * @param {string} tableName - Application-owned SQL table name.
 * @param {Object} expected - Expected schema contract.
 * @param {Object} options - Allow only missing additive issue/intent fields during an explicit migration.
 * @returns {Promise<void>} Resolves for a compatible table; otherwise throws the schema error.
 */
async function verifyTableDefinition(
  db,
  schemaName,
  tableName,
  expected,
  { allowLegacyIssueType = false, allowLegacyIntents = false } = {}
) {
  const [columns, indexes, checks] = await Promise.all([
    readColumns(db, schemaName, tableName),
    readIndexes(db, schemaName, tableName),
    readChecks(db, schemaName, tableName)
  ]);

  // Only the explicit migration accepts the exact schema from before issue_type.
  if (tableName === 'bot_monitor_evaluations' && allowLegacyIssueType && !columns.some(column => column.column_name === 'issue_type')) {
    const legacyColumns = { ...expected.columns };
    delete legacyColumns.issue_type;
    expected = {
      ...expected,
      columns: legacyColumns,
      requiredChecks: expected.requiredChecks.filter(name => name !== 'CK_bot_monitor_evaluations_issue_type')
    };
  }
  if (tableName === 'bot_monitor_evaluations' && allowLegacyIntents) {
    const legacyColumns = { ...expected.columns };
    for (const field of ['intent_id', 'intent_classified_at']) {
      if (!columns.some(column => column.column_name === field)) {
        delete legacyColumns[field];
      }
    }
    expected = { ...expected, columns: legacyColumns };
  }

  const mismatch =
    describeColumnMismatch(tableName, columns, expected.columns) ??
    describeIndexMismatch(tableName, indexes, expected) ??
    describeCheckMismatch(tableName, checks, expected.jsonColumn);

  const missingCheck = expected.requiredChecks?.find(
    name =>
      !checks.some(
        check =>
          check.constraint_name === databaseObjectName(name) && !booleanValue(check.is_disabled) && !booleanValue(check.is_not_trusted)
      )
  );

  if (mismatch || missingCheck) {
    throw schemaError(
      'SQLSERVER_INCOMPATIBLE_SCHEMA',
      `Existing table ${sqlTable(tableName, schemaName)} is incompatible: ${mismatch || `missing trusted check ${missingCheck}`}`
    );
  }
  const foreignKeys = [expected.foreignKey, ...(expected.foreignKeys || [])].filter(Boolean);
  if (foreignKeys.length) {
    const result = await query(
      db,
      `SELECT keys.name AS constraint_name, keys.is_disabled, keys.is_not_trusted,
        COL_NAME(keys.parent_object_id, mapping.parent_column_id) AS column_name,
        OBJECT_SCHEMA_NAME(keys.referenced_object_id) AS referenced_schema,
        OBJECT_NAME(keys.referenced_object_id) AS referenced_table,
        COL_NAME(keys.referenced_object_id, mapping.referenced_column_id) AS referenced_column
      FROM sys.foreign_keys AS keys
      INNER JOIN sys.foreign_key_columns AS mapping ON mapping.constraint_object_id = keys.object_id
      INNER JOIN sys.tables AS tables ON tables.object_id = keys.parent_object_id
      INNER JOIN sys.schemas AS schemas ON schemas.schema_id = tables.schema_id
      WHERE schemas.name = @schemaName AND tables.name = @tableName`,
      { schemaName, tableName: databaseObjectName(tableName) }
    );
    for (const foreignKey of foreignKeys) {
      const rows = result.recordset.filter(row => row.constraint_name === databaseObjectName(foreignKey.name));
      if (allowLegacyIntents && foreignKey.name === 'FK_bot_monitor_evaluations_intent' && !rows.length) {
        continue;
      }
      const row = rows[0];
      if (
        rows.length !== 1 ||
        booleanValue(row.is_disabled) ||
        booleanValue(row.is_not_trusted) ||
        row.column_name !== foreignKey.column ||
        row.referenced_schema !== schemaName ||
        row.referenced_table !== databaseObjectName(foreignKey.table) ||
        row.referenced_column !== (foreignKey.referencedColumn || 'session_id')
      ) {
        throw schemaError('SQLSERVER_INCOMPATIBLE_SCHEMA', `${tableName} requires trusted foreign key ${foreignKey.name}`);
      }
    }
  }
}

/**
 * Verify the application tables without creating or changing database objects.
 * @param {Object} db - SQL connection pool.
 * @param {string} requestedSchema - Configured SQL schema name.
 * @param {Object} options - Allow missing additive fields only while explicitly migrating.
 * @returns {Promise<void>} Resolves for the expected contract; otherwise throws a schema error.
 */
export async function verifyCoreSchema(
  db,
  requestedSchema,
  { allowLegacyIssueType = false, allowLegacyIntents = false, allowLegacyHandoffs = false, allowLegacyTransfers = false } = {}
) {
  const schemaName = databaseSchema(requestedSchema);
  databaseTablePrefix();

  if (!(await schemaExists(db, schemaName))) {
    throw schemaError(
      'SQLSERVER_SCHEMA_NOT_FOUND',
      `SQL Server schema [${schemaName}] does not exist; create it before starting the application`
    );
  }

  const missingTables = [];

  for (const tableName of coreTableNames) {
    if (!(await tableExists(db, schemaName, tableName))) {
      missingTables.push(tableName);
      continue;
    }

    await verifyTableDefinition(db, schemaName, tableName, tableDefinitions[tableName], { allowLegacyIssueType, allowLegacyIntents });
  }

  if (missingTables.length > 0) {
    throw schemaError(
      'SQLSERVER_MISSING_TABLE',
      `Missing SQL Server table(s): ${missingTables.map(name => sqlTable(name, schemaName)).join(', ')}`
    );
  }
  if (!allowLegacyIntents) {
    if (!(await tableExists(db, schemaName, 'bot_monitor_intents'))) {
      throw schemaError(
        'SQLSERVER_MISSING_TABLE',
        `Missing SQL Server table ${sqlTable('bot_monitor_intents', schemaName)}; run db:migrate`
      );
    }
    await verifyTableDefinition(db, schemaName, 'bot_monitor_intents', monitoringIntents);
  }
  if (!allowLegacyHandoffs) {
    if (!(await tableExists(db, schemaName, 'bot_conversation_handoffs'))) {
      throw schemaError(
        'SQLSERVER_MISSING_TABLE',
        `Missing SQL Server table ${sqlTable('bot_conversation_handoffs', schemaName)}; run db:migrate`
      );
    }
    await verifyTableDefinition(db, schemaName, 'bot_conversation_handoffs', conversationHandoffs);
  }
  if (!allowLegacyTransfers) {
    if (!(await tableExists(db, schemaName, 'bot_handoff_transfers'))) {
      throw schemaError(
        'SQLSERVER_MISSING_TABLE',
        `Missing SQL Server table ${sqlTable('bot_handoff_transfers', schemaName)}; run db:migrate`
      );
    }
    await verifyTableDefinition(db, schemaName, 'bot_handoff_transfers', handoffTransfers);
  }
}

/**
 * Substitute a validated schema/prefix and reject core migration SQL outside the approved table boundary.
 * @param {string} template - Trusted local core migration template.
 * @param {string} schemaName - Validated SQL schema name.
 * @returns {string} Safe core migration SQL; throws before execution for unsupported statements.
 */
function renderMigration(template, schemaName) {
  const sql = renderSchemaTemplate(template, schemaName);
  const physicalCoreTables = coreTableNames.map(databaseObjectName);
  const createdTables = [...sql.matchAll(/\bCREATE\s+TABLE\s+\[[^\]]+]\.\[([^\]]+)]/gi)].map(match => match[1]);
  const tableCreateCount = [...sql.matchAll(/\bCREATE\s+TABLE\b/gi)].length;
  const createdIndexTargets = [...sql.matchAll(/\bCREATE\s+INDEX\s+\[[^\]]+]\s+ON\s+\[[^\]]+]\.\[([^\]]+)]/gi)].map(match => match[1]);
  const indexCreateCount = [...sql.matchAll(/\bCREATE\s+INDEX\b/gi)].length;
  const qualifiedObjects = [...sql.matchAll(/\[([^\]]+)]\.\[([^\]]+)]/g)].map(match => ({ schema: match[1], name: match[2] }));
  const createKinds = [...sql.matchAll(/\bCREATE\s+([A-Z_]+)/gi)].map(match => match[1].toUpperCase());

  const createsOnlyCoreTables =
    tableCreateCount === physicalCoreTables.length &&
    createdTables.length === tableCreateCount &&
    physicalCoreTables.every(tableName => createdTables.includes(tableName));
  const indexesOnlyCoreTables =
    indexCreateCount === physicalCoreTables.length &&
    createdIndexTargets.length === indexCreateCount &&
    physicalCoreTables.every(tableName => createdIndexTargets.includes(tableName));
  const referencesOnlyCoreTables = qualifiedObjects.every(({ schema, name }) => schema === schemaName && physicalCoreTables.includes(name));
  const createsOnlyTablesAndIndexes = createKinds.every(kind => kind === 'TABLE' || kind === 'INDEX');

  if (
    !createsOnlyCoreTables ||
    !indexesOnlyCoreTables ||
    !referencesOnlyCoreTables ||
    !createsOnlyTablesAndIndexes ||
    /\bbot_(?:inbox|forms)\b/i.test(sql)
  ) {
    throw schemaError('SQLSERVER_UNSAFE_MIGRATION', 'Migration must create only the approved conversation-state and monitoring tables');
  }
  if (/\b(?:DROP|ALTER|INSERT|UPDATE|DELETE|MERGE|TRUNCATE|SELECT|EXEC(?:UTE)?|GRANT|DENY|REVOKE)\b/i.test(sql)) {
    throw schemaError('SQLSERVER_UNSAFE_MIGRATION', 'Core migration must not modify existing database objects or data');
  }

  return sql;
}

/**
 * Apply the same validated namespace to migration tables, indexes and constraints.
 * @param {string} template - Trusted migration SQL with schema/prefix placeholders.
 * @param {string} schemaName - Requested SQL schema.
 * @returns {string} Migration SQL for the selected production or testing tables.
 */
function renderSchemaTemplate(template, schemaName) {
  return template.replaceAll('{{schema}}', databaseSchema(schemaName)).replaceAll('{{prefix}}', databaseTablePrefix());
}

/**
 * Execute only the approved creation statements for missing application tables.
 * @param {Object} db - SQL connection pool.
 * @param {string} requestedSchema - Configured SQL schema name.
 * @returns {Promise<void>} Resolves after executing the core migration; preserves existing tables.
 */
async function applyCoreSchema(db, requestedSchema) {
  const schemaName = databaseSchema(requestedSchema);
  const template = (await Promise.all(schemaFiles.map(file => readFile(file, 'utf8')))).join('\n');
  const sql = renderMigration(template, schemaName);

  await db.request().batch(sql);
}

/**
 * Create missing core tables only after validating any existing application tables.
 * @param {Object} db - SQL connection pool.
 * @param {string} requestedSchema - Configured SQL schema name.
 * @returns {Promise<boolean>} Whether missing core tables were created.
 */
export async function initializeCoreSchema(db, requestedSchema) {
  try {
    await verifyCoreSchema(db, requestedSchema, {
      allowLegacyIssueType: true,
      allowLegacyIntents: true,
      allowLegacyHandoffs: true,
      allowLegacyTransfers: true
    });

    return false;
  } catch (error) {
    if (error?.code !== 'SQLSERVER_MISSING_TABLE') {
      throw error;
    }
  }

  await applyCoreSchema(db, requestedSchema);
  await verifyCoreSchema(db, requestedSchema, {
    allowLegacyIssueType: true,
    allowLegacyIntents: true,
    allowLegacyHandoffs: true,
    allowLegacyTransfers: true
  });

  return true;
}

/**
 * Validate the previous table contract, apply the additive issue column, and verify the result.
 * @param {Object} db - SQL connection pool.
 * @param {string} requestedSchema - Configured SQL schema name.
 * @returns {Promise<void>} Resolves after a compatible upgrade; preserves existing session records.
 */
export async function applyIssueTypeSchema(db, requestedSchema) {
  const schemaName = databaseSchema(requestedSchema);
  await verifyCoreSchema(db, schemaName, {
    allowLegacyIssueType: true,
    allowLegacyIntents: true,
    allowLegacyHandoffs: true,
    allowLegacyTransfers: true
  });
  const template = await readFile(new URL('../../../migrations/003_monitor_issue_type.sql', import.meta.url), 'utf8');
  await db.request().batch(renderSchemaTemplate(template, schemaName));
  await verifyCoreSchema(db, schemaName, { allowLegacyIntents: true, allowLegacyHandoffs: true, allowLegacyTransfers: true });
}

/**
 * Add the dynamic intent catalogue and nullable session assignments after validating existing storage.
 * @param {Object} db - Explicit migration SQL connection pool.
 * @param {string} requestedSchema - Configured SQL schema name.
 * @returns {Promise<void>} Completes an additive, rerunnable upgrade without changing existing evaluations.
 */
export async function applyIntentSchema(db, requestedSchema) {
  const schemaName = databaseSchema(requestedSchema);
  await verifyCoreSchema(db, schemaName, { allowLegacyIntents: true, allowLegacyHandoffs: true, allowLegacyTransfers: true });
  if (await tableExists(db, schemaName, 'bot_monitor_intents')) {
    await verifyTableDefinition(db, schemaName, 'bot_monitor_intents', monitoringIntents);
  }
  const template = await readFile(new URL('../../../migrations/004_monitor_customer_intents.sql', import.meta.url), 'utf8');
  await db.request().batch(renderSchemaTemplate(template, schemaName));
  await verifyCoreSchema(db, schemaName, { allowLegacyHandoffs: true, allowLegacyTransfers: true });
}

/**
 * Create durable handoff storage after checking existing application tables and any prior handoff table.
 * @param {Object} db - Explicit migration SQL connection pool.
 * @param {string} requestedSchema - Configured SQL schema name.
 * @returns {Promise<void>} Completes a rerunnable upgrade without changing saved monitoring records.
 */
export async function applyHandoffSchema(db, requestedSchema) {
  const schemaName = databaseSchema(requestedSchema);
  await verifyCoreSchema(db, schemaName, { allowLegacyHandoffs: true, allowLegacyTransfers: true });
  if (await tableExists(db, schemaName, 'bot_conversation_handoffs')) {
    await verifyTableDefinition(db, schemaName, 'bot_conversation_handoffs', conversationHandoffs);
  }
  const template = await readFile(new URL('../../../migrations/005_conversation_handoffs.sql', import.meta.url), 'utf8');
  await db.request().batch(renderSchemaTemplate(template, schemaName));
  await verifyCoreSchema(db, schemaName, { allowLegacyTransfers: true });
}

/**
 * Add indexed, immutable transfer history without rewriting existing monitoring results.
 * @param {Object} db - Explicit migration SQL connection pool.
 * @param {string} requestedSchema - Configured SQL schema name.
 * @returns {Promise<void>} Creates missing history storage and verifies all application tables.
 */
export async function applyHandoffTransferSchema(db, requestedSchema) {
  const schemaName = databaseSchema(requestedSchema);
  await verifyCoreSchema(db, schemaName, { allowLegacyTransfers: true });
  if (await tableExists(db, schemaName, 'bot_handoff_transfers')) {
    await verifyTableDefinition(db, schemaName, 'bot_handoff_transfers', handoffTransfers);
  }
  const template = await readFile(new URL('../../../migrations/006_handoff_transfers.sql', import.meta.url), 'utf8');
  await db.request().batch(renderSchemaTemplate(template, schemaName));
  await verifyCoreSchema(db, schemaName);
}

/** Verify queue and link-evidence storage before accepting any messages. */
export async function verifyMessagingSchema(db, requestedSchema) {
  const schemaName = databaseSchema(requestedSchema);
  for (const [name, definition] of Object.entries(messagingTables)) {
    if (!(await tableExists(db, schemaName, name))) {
      throw schemaError('SQLSERVER_MISSING_TABLE', `Missing SQL Server table ${sqlTable(name, schemaName)}; run db:migrate`);
    }
    await verifyTableDefinition(db, schemaName, name, definition);
  }
}

/** Create only the missing messaging tables during the explicit migration. */
export async function applyMessagingSchema(db, requestedSchema) {
  const schemaName = databaseSchema(requestedSchema);
  await verifyCoreSchema(db, schemaName);
  for (const [name, definition] of Object.entries(messagingTables)) {
    if (await tableExists(db, schemaName, name)) {
      await verifyTableDefinition(db, schemaName, name, definition);
    }
  }
  const template = await readFile(new URL('../../../migrations/007_durable_messaging.sql', import.meta.url), 'utf8');
  await db.request().batch(renderSchemaTemplate(template, schemaName));
  await verifyMessagingSchema(db, schemaName);
}

/** Update legacy satisfaction scores and return the count of reclassified sessions. */
export async function applyMonitoringScoresSchema(db, requestedSchema) {
  const schemaName = databaseSchema(requestedSchema);
  await verifyTableDefinition(db, schemaName, 'bot_monitor_evaluations', monitoringEvaluations);
  const template = await readFile(new URL('../../../migrations/008_monitor_satisfaction_scores.sql', import.meta.url), 'utf8');
  const result = await db.request().batch(renderSchemaTemplate(template, schemaName));
  return result.recordset[0].reclassified;
}
