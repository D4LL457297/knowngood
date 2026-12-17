package main

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
	"text/template"
)

func toYaml(v any) string { return strings.TrimSuffix(emit(v, 0), "\n") }

func scalar(v any) string {
	switch t := v.(type) {
	case string:
		b, _ := json.Marshal(t)
		if t != "" && !strings.ContainsAny(t, ":#{}[]&*!|>'\"%@`,") && strings.TrimSpace(t) == t {
			return t
		}
		return string(b)
	case nil:
		return "null"
	default:
		return fmt.Sprint(t)
	}
}

func emit(v any, ind int) string {
	pad := strings.Repeat("  ", ind)
	var sb strings.Builder
	switch t := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(t))
		for k := range t {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			switch c := t[k].(type) {
			case map[string]any, []any:
				sb.WriteString(pad + k + ":\n" + emit(c, ind+1))
			default:
				sb.WriteString(pad + k + ": " + scalar(c) + "\n")
			}
		}
	case []any:
		for _, it := range t {
			s := emit(it, ind+1)
			s = strings.TrimPrefix(s, strings.Repeat("  ", ind+1))
			sb.WriteString(pad + "- " + s)
		}
	default:
		sb.WriteString(pad + scalar(t) + "\n")
	}
	return sb.String()
}

func main() {
	var data map[string]any
	json.Unmarshal([]byte(os.Args[1]), &data)
	funcs := template.FuncMap{
		"toYaml":  toYaml,
		"nindent": func(n int, s string) string { p := strings.Repeat(" ", n); return "\n" + p + strings.ReplaceAll(s, "\n", "\n"+p) },
		"quote":   func(v any) string { return fmt.Sprintf("%q", fmt.Sprint(v)) },
	}
	for _, f := range os.Args[2:] {
		b, _ := os.ReadFile(f)
		t := template.Must(template.New(f).Option("missingkey=error").Funcs(funcs).Parse(string(b)))
		fmt.Println("---")
		if err := t.Execute(os.Stdout, data); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}
}
