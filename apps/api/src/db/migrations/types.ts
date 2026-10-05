export interface Migration {
  /** Unique, sortable id. Never rename or edit an applied migration — add a new one. */
  id: string;
  sql: string;
}
