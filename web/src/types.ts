/** Types mirroring contracts/schema.graphql. */
export type TodoStatus = "OPEN" | "COMPLETED";
export type Priority = "LOW" | "NORMAL" | "HIGH";
export type TodoSort = "POSITION" | "DUE_DATE" | "PRIORITY" | "CREATED_AT";
export type SortDirection = "ASC" | "DESC";
export type ErrorCode = "VALIDATION" | "NOT_FOUND" | "CONFLICT" | "FORBIDDEN";

export type User = { id: string; email: string; name: string; role: string };
export type TodoListInfo = { id: string; name: string; version: number; openCount: number };
export type Subtask = { id: string; title: string; done: boolean };
export type SubtaskInput = { id?: string; title: string; done: boolean };

export type Todo = {
  id: string;
  listId: string;
  title: string;
  notes: string | null;
  status: TodoStatus;
  priority: Priority;
  dueDate: string | null;
  tags: string[];
  subtasks: Subtask[];
  version: number;
  deletedAt: string | null;
};

export type TodoFilter = { listId?: string; status?: TodoStatus; search?: string; deleted?: boolean };
export type UpdateTodoInput = {
  title?: string;
  notes?: string | null;
  priority?: Priority;
  dueDate?: string | null;
  tags?: string[];
  subtasks?: SubtaskInput[];
};

export type UserError = { code: ErrorCode; message: string; field: string | null };
export type ListPayload = { list: TodoListInfo | null; errors: UserError[] };
export type TodoPayload = { todo: Todo | null; errors: UserError[] };
export type DeletePayload = { id: string | null; errors: UserError[] };
export type BulkPayload = { affected: number; errors: UserError[] };
