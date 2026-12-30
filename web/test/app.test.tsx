import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { expect, test } from "vitest";
import { App } from "../src/App.tsx";
import { startFakeServer, type FakeServer } from "./fakeServer.ts";

const byId = (id: string): HTMLElement => screen.getByTestId(id);
const titles = (): (string | null)[] => screen.queryAllByTestId("todo-title").map((title) => title.textContent);
const url = (): string => window.location.pathname + window.location.search;
const row = (id: string): ReturnType<typeof within> =>
  within(document.querySelector<HTMLElement>(`[data-todo-id="${id}"]`)!);
const status = (text: string): Promise<void> => waitFor(() => expect(byId("status-message").textContent).toBe(text));

async function open(path = "/?list=list-home", prepare?: (server: FakeServer) => void): Promise<{ server: FakeServer; user: UserEvent }> {
  window.history.replaceState(null, "", path);
  const server = startFakeServer();
  prepare?.(server);
  render(<App />);
  await waitFor(() => {
    expect(screen.queryByTestId("loading")).toBeNull();
    expect(screen.queryByRole("main")).not.toBeNull();
  });
  return { server, user: userEvent.setup() };
}

test("signing in returns to the page that was asked for and stores no token", async () => {
  window.history.replaceState(null, "", "/?list=list-work&status=OPEN");
  startFakeServer({ signedIn: false });
  render(<App />);
  const user = userEvent.setup();
  await screen.findByRole("heading", { name: "Sign in to Demo Todo" });
  expect(url()).toMatch(/^\/login\?next=/);

  await user.type(screen.getByLabelText("Email"), "ana@example.test");
  await user.type(screen.getByLabelText("Password"), "wrong{Enter}");
  expect((await screen.findByRole("alert")).textContent).toBe("Email or password is incorrect.");
  expect(document.activeElement).toBe(byId("login-email"));

  await user.clear(byId("login-password"));
  await user.type(byId("login-password"), "demo-password");
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  await waitFor(() => expect(titles()).toEqual(["Send the report"]));
  expect(url()).toBe("/?list=list-work&status=OPEN");
  expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
});

test("a login link can't send the user to another site", async () => {
  await open("/login?next=//evil.test/x");
  await waitFor(() => expect(url()).toBe("/?list=list-home"));
});

test("signs out from the account menu", async () => {
  const { user } = await open();
  await user.click(byId("user-menu"));
  await user.keyboard("{Escape}");
  expect(byId("user-menu").getAttribute("aria-expanded")).toBe("false");
  await user.click(byId("user-menu"));
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  await screen.findByTestId("login-form");
  expect(url()).toBe("/login");
});

test("an ended session leads to the login page", async () => {
  const { server, user } = await open();
  server.endSession();
  await user.click(byId("filter-open"));
  await screen.findByTestId("login-form");
});

test("adding a todo clears the field, keeps the focus there and updates the counts", async () => {
  const { user } = await open();
  expect(byId("open-count").textContent).toBe("2 open");
  await user.type(byId("todo-create-title"), "  Call Ben  {Enter}");
  await status('"Call Ben" added.');
  expect(titles()).toEqual(["Buy milk", "Water the plants", "Pay the rent", "Call Ben"]);
  expect(byId("open-count").textContent).toBe("3 open");
  expect(document.activeElement).toBe(byId("todo-create-title"));
  expect((byId("todo-create-title") as HTMLInputElement).value).toBe("");
});

test("a rejected title shows why and keeps the focus and the text", async () => {
  const { server, user } = await open();
  await user.click(byId("todo-create-submit"));
  expect((await screen.findByRole("alert")).textContent).toBe("Enter a title.");
  expect(document.activeElement).toBe(byId("todo-create-title"));
  expect(server.requests.some((request) => request.operation === "CreateTodo")).toBe(false);

  await user.click(byId("todo-create-title"));
  await user.paste("x".repeat(201));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Title is too long"));
  expect((byId("todo-create-title") as HTMLInputElement).value).toHaveLength(201);
});

test("retrying after a lost answer doesn't create the todo twice", async () => {
  const { server, user } = await open();
  server.failNext("CreateTodo", "lost-answer");
  await user.type(byId("todo-create-title"), "Call Ben{Enter}");
  await screen.findByRole("alert");
  expect((byId("todo-create-title") as HTMLInputElement).value).toBe("Call Ben");
  await user.click(byId("todo-create-submit"));
  await status('"Call Ben" added.');
  expect(server.todos.filter((todo) => todo.title === "Call Ben")).toHaveLength(1);
});

test("a server failure shows no internals", async () => {
  const { server, user } = await open();
  server.failNext("CreateTodo");
  await user.type(byId("todo-create-title"), "Call Ben{Enter}");
  expect((await screen.findByTestId("error-message")).textContent).toBe("Something went wrong on the server. Try again.");
});

test("completing under the Open filter moves the focus to the next todo", async () => {
  const { user } = await open("/?list=list-home&status=OPEN");
  await user.click(screen.getByRole("checkbox", { name: 'Complete "Buy milk"' }));
  await waitFor(() => expect(titles()).toEqual(["Water the plants"]));
  expect(document.activeElement).toBe(byId("todo-toggle"));
  await user.keyboard(" ");
  await screen.findByTestId("empty-state");
  expect(document.activeElement).toBe(byId("todo-create-title"));
});

test("a failed toggle goes back and says why", async () => {
  const { server, user } = await open();
  server.failNext("ChangeTodo", "network");
  await user.click(row("todo-milk").getByRole("checkbox"));
  expect((await row("todo-milk").findByRole("alert")).textContent).toContain("Can't reach the server");
  expect((row("todo-milk").getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
});

test("edits a title inline: Escape cancels, Enter saves, focus returns to the title", async () => {
  const { server, user } = await open();
  const title = (): HTMLElement => row("todo-milk").getByTestId("todo-title");
  title().focus();
  await user.keyboard("{Enter}");
  await user.keyboard("Something else{Escape}");
  expect(title().textContent).toBe("Buy milk");
  expect(document.activeElement).toBe(title());
  await user.keyboard("{Enter}");
  await user.keyboard("Buy oat milk{Enter}");
  await status('"Buy oat milk" saved.');
  expect(document.activeElement).toBe(title());
  expect(server.todo("todo-milk").title).toBe("Buy oat milk");
});

test("a title conflict keeps the text, and saves after Reload", async () => {
  const { server, user } = await open();
  await user.click(row("todo-milk").getByTestId("todo-title"));
  await user.keyboard("My title");
  Object.assign(server.todo("todo-milk"), { title: "Their title", version: 2 });
  await user.keyboard("{Enter}");
  const alert = await screen.findByRole("alert");
  await user.click(within(alert).getByRole("button", { name: "Reload" }));
  await status('Reloaded. The saved title is "Their title"; your text is kept.');
  const input = byId("todo-edit-title") as HTMLInputElement;
  expect(input.value).toBe("My title");
  expect(document.activeElement).toBe(input);
  await user.keyboard("{Enter}");
  await status('"My title" saved.');
  expect(server.todo("todo-milk").title).toBe("My title");
});

test("a details conflict keeps edited fields and takes over the others", async () => {
  const { server, user } = await open();
  await user.click(row("todo-milk").getByTestId("todo-details"));
  await user.type(screen.getByLabelText("Notes"), "Two litres");
  Object.assign(server.todo("todo-milk"), { priority: "HIGH", version: 2 });
  // Another change refreshes the list; the draft must still count as based on the old version.
  await user.click(row("todo-plants").getByRole("checkbox"));
  await status('"Water the plants" completed.');
  await user.click(byId("todo-save"));
  await user.click(await screen.findByTestId("conflict-reload"));
  await waitFor(() => expect((byId("todo-priority") as HTMLSelectElement).value).toBe("HIGH"));
  expect((byId("todo-notes") as HTMLTextAreaElement).value).toBe("Two litres");
  await user.click(byId("todo-save"));
  await status('"Buy milk" saved.');
  expect(server.todo("todo-milk")).toMatchObject({ notes: "Two litres", priority: "HIGH", tags: ["shopping"] });
});

test("saves only the changed details and clears with null", async () => {
  const { server, user } = await open();
  await user.click(row("todo-milk").getByTestId("todo-details"));
  await user.clear(screen.getByLabelText("Due date"));
  await user.clear(byId("todo-tags"));
  await user.type(byId("todo-tags"), "food, shop , food,");
  await user.click(byId("todo-save"));
  await status('"Buy milk" saved.');
  expect(server.requests.find((request) => request.operation === "UpdateTodo")?.variables.input).toEqual({ dueDate: null, tags: ["food", "shop"] });
});

test("saving the notes leaves a tag with a comma alone", async () => {
  const { server, user } = await open("/?list=list-home", (fake) => {
    fake.todo("todo-milk").tags = ["Paris, France"];
  });
  await user.click(row("todo-milk").getByTestId("todo-details"));
  await user.type(byId("todo-notes"), "Pack");
  await user.click(byId("todo-save"));
  await status('"Buy milk" saved.');
  expect(server.requests.find((request) => request.operation === "UpdateTodo")?.variables.input).toEqual({ notes: "Pack" });
  expect(server.todo("todo-milk").tags).toEqual(["Paris, France"]);
});

test("the page's own subtask change doesn't conflict with an open draft", async () => {
  const { server, user } = await open("/?list=list-work");
  await user.click(byId("todo-details"));
  await user.type(byId("todo-notes"), "Ask Ben");
  await user.click(screen.getByRole("checkbox", { name: "Draft" }));
  await user.click(screen.getByRole("checkbox", { name: "Review" }));
  await user.type(screen.getByLabelText("New subtask"), "Send{Enter}");
  await status('Subtask "Send" added.');
  expect(document.activeElement).toBe(byId("subtask-create-title"));
  await user.click(byId("todo-save"));
  await status('"Send the report" saved.');
  expect(server.todo("todo-report")).toMatchObject({
    notes: "Ask Ben",
    subtasks: [{ title: "Draft", done: false }, { title: "Review", done: true }, { title: "Send", done: false }],
  });
});

test("deleting moves the focus to the next todo; the trash restores it", async () => {
  const { user } = await open();
  await user.click(screen.getByRole("button", { name: 'Delete "Buy milk"' }));
  await waitFor(() => expect(titles()).toEqual(["Water the plants", "Pay the rent"]));
  expect(document.activeElement).toBe(row("todo-plants").getByRole("checkbox"));

  await user.click(screen.getByRole("link", { name: "Trash" }));
  await waitFor(() => expect(titles().sort()).toEqual(["Buy milk", "Old idea"]));
  expect(url()).toBe("/trash");
  await user.click(screen.getByRole("button", { name: 'Restore "Buy milk"' }));
  await waitFor(() => expect(titles()).toEqual(["Old idea"]));
  expect(document.activeElement).toBe(byId("todo-restore"));
  await user.keyboard("{Enter}");
  expect((await screen.findByTestId("empty-state")).textContent).toBe("The trash is empty.");
});

test("filter, search and sort live in the address and follow Back", async () => {
  const { user } = await open();
  await user.click(byId("filter-completed"));
  await waitFor(() => expect(titles()).toEqual(["Pay the rent"]));
  expect(byId("filter-completed").getAttribute("aria-pressed")).toBe("true");
  await user.click(byId("filter-all"));
  await user.selectOptions(screen.getByLabelText("Sort by"), "PRIORITY");
  await user.click(byId("sort-direction"));
  await waitFor(() => expect(titles()).toEqual(["Pay the rent", "Buy milk", "Water the plants"]));
  await user.type(screen.getByRole("searchbox", { name: "Search" }), "the");
  await waitFor(() => expect(titles()).toEqual(["Pay the rent", "Water the plants"]));
  expect(url()).toBe("/?list=list-home&search=the&sort=PRIORITY&direction=DESC");

  act(() => window.history.back());
  await waitFor(() => expect(url()).toBe("/?list=list-home&sort=PRIORITY"));
  await waitFor(() => expect((byId("search") as HTMLInputElement).value).toBe(""));
  await waitFor(() => expect(titles()).toEqual(["Water the plants", "Buy milk", "Pay the rent"]));
});

test("a save that finishes late doesn't bring back the view the user left", async () => {
  const { server, user } = await open();
  const release = server.hold("ChangeTodo");
  await user.click(row("todo-milk").getByRole("checkbox"));
  await user.click(byId("filter-open"));
  await waitFor(() => expect(titles()).toEqual(["Buy milk", "Water the plants"]));
  release();
  await status('"Buy milk" completed.');
  await waitFor(() => expect(titles()).toEqual(["Water the plants"]));
});

test("loads more, focuses the first new todo and keeps the pages after a change", async () => {
  const { user } = await open("/?list=list-home", (server) => {
    for (let n = 1; n <= 40; n++) server.addTodo({ title: `Bulk ${n}` });
  });
  expect(titles()).toHaveLength(20);
  await user.click(byId("load-more"));
  await waitFor(() => expect(titles()).toHaveLength(40));
  await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe('Complete "Bulk 18"'));
  await user.keyboard(" ");
  await status('"Bulk 18" completed.');
  await waitFor(() => expect(titles()).toHaveLength(40));
  await user.type(byId("todo-create-title"), "Last one{Enter}");
  await status('"Last one" added. It isn\'t in the todos shown now.');
});

test("completes all and clears the completed ones", async () => {
  const { user } = await open();
  await user.click(byId("toggle-all"));
  await status("2 todos completed.");
  expect(byId("open-count").textContent).toBe("0 open");
  expect(byId("toggle-all").getAttribute("aria-disabled")).toBe("true");
  await user.click(byId("clear-completed"));
  await status("3 todos cleared.");
  expect(byId("empty-state").textContent).toContain("Nothing here yet");
});

test("creates, renames and deletes a list with the focus following", async () => {
  const { user } = await open();
  await user.type(screen.getByLabelText("New list"), "Garden{Enter}");
  await screen.findByRole("heading", { name: "Garden", level: 1 });
  expect(url()).toMatch(/^\/\?list=list-\d+$/);
  await waitFor(() => expect(document.activeElement).toBe(byId("todo-create-title")));

  await user.click(byId("list-rename"));
  await user.keyboard("Balcony{Enter}");
  await status('List renamed to "Balcony".');
  expect(document.activeElement).toBe(byId("list-rename"));

  await user.click(byId("list-delete"));
  await user.click(byId("list-delete-confirm"));
  await status('List "Balcony" deleted.');
  expect(screen.getAllByTestId("list-item").map((item) => item.dataset.listId)).toEqual(["list-home", "list-work"]);
  expect(document.activeElement?.getAttribute("aria-current")).toBe("page");
});

test("a list name conflict keeps the text, and saves after Reload", async () => {
  const { server, user } = await open();
  await user.click(byId("list-rename"));
  await user.keyboard("House");
  Object.assign(server.lists[0]!, { name: "Flat", version: 2 });
  await user.keyboard("{Enter}");
  await user.click(await screen.findByTestId("conflict-reload"));
  await status('Reloaded. The saved name is "Flat"; your text is kept.');
  await user.keyboard("{Enter}");
  await status('List renamed to "House".');
});

test("a failed load offers a retry", async () => {
  const { user } = await open("/?list=list-home", (server) => server.failNext("Todos", "network"));
  const alert = await screen.findByRole("alert");
  expect(screen.queryByTestId("empty-state")).toBeNull();
  await user.click(within(alert).getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(titles()).toHaveLength(3));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("without lists, or with an unknown one, the page says so", async () => {
  await open("/", (server) => server.lists.splice(0));
  expect((await screen.findByTestId("empty-state")).textContent).toContain("You have no lists yet");
  act(() => {
    window.history.replaceState(null, "", "/?list=nope");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  expect(byId("empty-state")).not.toBeNull();
});
