package linear

import "github.com/ouijit/ouijit/ouid-go/internal/machines"

func init() {
	machines.LinearKey = func(project string) string {
		if c := readCredential(project); c != nil && c.storage != "relayed" {
			return c.apiKey
		}
		return ""
	}
}
