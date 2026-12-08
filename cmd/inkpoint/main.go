package main

import "fmt"

// version is populated during release builds or defaults to dev.
var version = "0.1.0-poc"

func main() {
	fmt.Printf("Inkpoint MyGo Native UI PoC (%s)\n", version)
}
