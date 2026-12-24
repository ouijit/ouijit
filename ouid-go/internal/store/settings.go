package store

import "database/sql"

// GlobalSetting is a global_settings value, and whether there is one.
func GlobalSetting(key string) (string, bool) {
	var v string
	err := DB().QueryRow(`SELECT value FROM global_settings WHERE key = ?`, key).Scan(&v)
	if err == sql.ErrNoRows || err != nil {
		return "", false
	}
	return v, true
}

func SetGlobalSetting(key, value string) error {
	_, err := DB().Exec(`INSERT INTO global_settings (key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, value)
	return err
}

func DeleteGlobalSetting(key string) error {
	_, err := DB().Exec(`DELETE FROM global_settings WHERE key = ?`, key)
	return err
}

// GlobalSettingsWithPrefix are the settings whose keys start with prefix.
func GlobalSettingsWithPrefix(prefix string) (map[string]string, error) {
	rows, err := DB().Query(`SELECT key, value FROM global_settings WHERE substr(key, 1, length(?)) = ?`, prefix, prefix)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, rows.Err()
}
