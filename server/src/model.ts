export type Role = "user" | "admin";
export type TodoStatus = "OPEN" | "COMPLETED";
export const priorities = ["LOW", "NORMAL", "HIGH"] as const;
export type Priority = (typeof priorities)[number];

export interface UserDoc {
  _id: string;
  email: string;
  name: string;
  role: Role;
  passwordHash: string;
}

export interface ListDoc {
  _id: string;
  ownerId: string;
  name: string;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

export interface TodoDoc {
  _id: string;
  ownerId: string;
  listId: string;
  title: string;
  notes: string | null;
  status: TodoStatus;
  priority: Priority;
  dueDate: string | null;
  tags: string[];
  subtasks: Subtask[];
  position: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  deletedAt: Date | null;
}

export interface IdempotencyDoc {
  _id: { ownerId: string; key: string };
  bodyHash: string;
  /** The first response. */
  todo: TodoDoc;
  stored: boolean;
  createdAt: Date;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
}

export interface List {
  id: string;
  name: string;
  version: number;
  openCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Todo {
  id: string;
  listId: string;
  title: string;
  notes: string | null;
  status: TodoStatus;
  priority: Priority;
  dueDate: string | null;
  tags: string[];
  subtasks: Subtask[];
  position: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  deletedAt: string | null;
}

export interface SubtaskInput {
  id?: string;
  title: string;
  done?: boolean;
}

export interface UpdateTodoInput {
  listId?: string;
  title?: string;
  notes?: string | null;
  priority?: Priority;
  dueDate?: string | null;
  tags?: string[];
  subtasks?: SubtaskInput[];
  position?: number;
}

export type CreateTodoInput = Omit<UpdateTodoInput, "position"> & { listId: string; title: string };

export type TodoSort = "POSITION" | "DUE_DATE" | "PRIORITY" | "CREATED_AT";

export interface TodoQuery {
  listId?: string;
  status?: TodoStatus;
  priority?: Priority;
  tag?: string;
  search?: string;
  dueBefore?: string;
  deleted: boolean;
  sort: TodoSort;
  direction: "ASC" | "DESC";
  limit: number;
  cursor?: string;
}

export interface TodoPage {
  items: { todo: Todo; cursor: string }[];
  hasNextPage: boolean;
  totalCount: number;
}
