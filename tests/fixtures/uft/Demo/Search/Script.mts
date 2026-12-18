Window("Demo").WinEdit("Query").Set DataTable("Query")
Window("Demo").WinButton("Find").Click
Window("Demo").WinObject("Record").CheckProperty "name", DataTable("Expected")
