package board

// CreateTodo adds a task to the todo column under the next number, for a slice
// that makes one from something outside the board: an issue, a pull request.
func CreateTodo(project, name, prompt string) (int, error) {
	n, err := nextTaskNumber(project)
	if err != nil {
		return 0, err
	}
	if _, err := createTask(project, n, name, newTask{Status: "todo", Prompt: prompt}); err != nil {
		return 0, err
	}
	return n, nil
}
