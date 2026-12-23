//go:build js && wasm

// Command wasm exposes the engine to the browser for the live preview.
package main

import (
	"encoding/json"
	"syscall/js"

	"github.com/yashwant-yarra/Headroom/engine"
)

var sim *engine.Sim

func result(v any, err error) any {
	if err != nil {
		return map[string]any{"error": err.Error()}
	}
	b, _ := json.Marshal(v)
	return string(b)
}

func main() {
	js.Global().Set("simCatalog", js.FuncOf(func(this js.Value, args []js.Value) any {
		return result(engine.Catalog, nil)
	}))
	// simLoad(graphJSON) -> {error} on failure, "" on success. Keeps the old sim if the graph is invalid.
	js.Global().Set("simLoad", js.FuncOf(func(this js.Value, args []js.Value) any {
		var g engine.Graph
		if err := json.Unmarshal([]byte(args[0].String()), &g); err != nil {
			return result(nil, err)
		}
		s, err := engine.New(g)
		if err != nil {
			return result(nil, err)
		}
		sim = s
		return ""
	}))
	js.Global().Set("simSetRPS", js.FuncOf(func(this js.Value, args []js.Value) any {
		if sim != nil {
			sim.SetTotalRPS(args[0].Float())
		}
		return nil
	}))
	// simSetDegraded(id, share) takes a component down in the live preview only (chaos mode).
	js.Global().Set("simSetDegraded", js.FuncOf(func(this js.Value, args []js.Value) any {
		if sim != nil {
			sim.SetDegraded(args[0].String(), args[1].Float())
		}
		return nil
	}))
	js.Global().Set("simStep", js.FuncOf(func(this js.Value, args []js.Value) any {
		if sim == nil {
			return ""
		}
		st := sim.Step(args[0].Float())
		spent := sim.TimeSpent()
		st.Time = &spent
		return result(st, nil)
	}))
	select {}
}
