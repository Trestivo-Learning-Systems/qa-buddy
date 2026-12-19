using System.Text.RegularExpressions;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Definitions;

sealed partial class DesktopAgent
{
    private Response SetFormsState(Command command)
    {
        var name = command.Name;
        var value = command.Value;
        var combo = command.Op == "state.select-item";
        var radio = command.Op == "state.set-radio";
        var action = command.Op!["state.".Length..];
        if (name == null || value == null || action.Length + name.Length + value.Length + 4 > 250 ||
            !Regex.IsMatch(name, @"\A(@id:[a-zA-Z0-9_.-]{1,80}|@scope:[a-zA-Z0-9_.-]{1,80}(/[a-zA-Z0-9_.-]{1,80}){1,8})\z") ||
            IdentityCheck.SensitiveIdentifier.IsMatch(name) ||
            !Regex.IsMatch(value, @"\A[a-zA-Z0-9_.-][a-zA-Z0-9_. -]{0,98}\z") || value.EndsWith(' ') ||
            (!combo && value != "ON" && (radio || value != "OFF")))
            throw new Refusal("Expected a mapped control and supported state.");

        var owner = CheckPin();
        var scoped = name.StartsWith("@scope:", StringComparison.Ordinal);
        var id = scoped ? name.Split('/')[^1] : name[4..];
        var role = combo ? ControlType.ComboBox : radio ? ControlType.RadioButton : ControlType.CheckBox;
        IntPtr handle = 0;
        AutomationElement Target(OwnedDesktop.DropdownPin? popup = null)
        {
            if (CheckPin(popup) != owner) throw new WindowChanged();
            var window = Resolve(owner);
            var element = scoped ? ScopedTarget(window, name) : FormsTarget(window, id);
            VerifyReadable(element);
            var current = element.Properties.NativeWindowHandle.ValueOrDefault;
            if (element.ControlType != role || element.Properties.AutomationId.ValueOrDefault != id ||
                (handle != 0 && handle != current))
                throw new Refusal("Windows control type or identity changed.");
            App.VerifyStateControl(owner, current, combo);
            handle = current;
            return element;
        }

        bool Checked(AutomationElement element)
        {
            if (radio)
            {
                if (!element.Patterns.SelectionItem.IsSupported) throw new Refusal("Radio selection unavailable.");
                return element.Patterns.SelectionItem.Pattern.IsSelected.Value;
            }
            if (!element.Patterns.Toggle.IsSupported) throw new Refusal("Checkbox state unavailable.");
            return element.Patterns.Toggle.Pattern.ToggleState.Value switch
            {
                ToggleState.On => true,
                ToggleState.Off => false,
                _ => throw new Refusal("Cannot change an indeterminate checkbox.")
            };
        }

        var first = Target();
        if (combo)
        {
            var binding = App.PinDropdown(owner, handle, selectedGroup);
            SelectItem(binding, Target, value);
        }
        else
        {
            var desired = value == "ON";
            var before = Checked(first);
            var current = Target();
            if (Checked(current) != before) throw new Refusal("Control state changed before dispatch.");
            if (before != desired)
            {
                if (radio) current.Patterns.SelectionItem.Pattern.Select();
                else
                {
                    if (before) App.VerifyTwoStateCheck(owner, handle);
                    current.Patterns.Toggle.Pattern.Toggle();
                }
            }
            if (Checked(Target()) != desired) throw new Refusal("Cannot confirm requested check state.");
        }
        if (CheckPin() != owner) throw new WindowChanged();
        return new(true, Matched: true, Selected: selectedGroup.Length > 1, WindowToken: owner.Cookie.ToString());
    }

    private void RequireDropdownState(OwnedDesktop.DropdownPin binding, bool expanded)
    {
        CheckPin(binding with { ExpectedExpanded = expanded });
    }

    private void SelectItem(OwnedDesktop.DropdownPin binding,
        Func<OwnedDesktop.DropdownPin?, AutomationElement> resolve, string expected)
    {
        var owner = binding.Form;
        var handle = binding.Combo.Handle;
        bool expanding = false;
        AutomationElement Target() => resolve(expanding ? binding : null);
        (int Count, int Index) ReadState() => App.ComboState(owner, handle);
        IntPtr ListHandle() => App.ComboList(owner, handle);
        void VerifyUnique(int index) => App.VerifyUniqueItem(owner, handle, index, expected);

        var initial = ReadState();

        // Once the last dropped-state query has run, keep checking the
        // pinned windows without sending another query into the application.
        OwnedDesktop.DropdownPin WindowCheck(bool expanded) =>
            binding with { ExpectedExpanded = expanded, RecheckWindowsOnly = true };

        var dropdown = Target();
        if (!dropdown.Patterns.ExpandCollapse.IsSupported) throw new Refusal("Dropdown inspection unavailable.");
        var expand = dropdown.Patterns.ExpandCollapse.Pattern;
        if (expand.ExpandCollapseState.Value != ExpandCollapseState.Collapsed)
            throw new Refusal("Close the dropdown before selecting an item.");

        static DropdownItemState ReadItem(AutomationElement item) => new(
            item.Properties.ProcessId.Value, item.Properties.IsEnabled.Value, item.Properties.IsPassword.Value,
            IdentityCheck.SensitiveIdentifier.IsMatch(item.Properties.AutomationId.ValueOrDefault ?? ""),
            item.ControlType == ControlType.ListItem);

        static string Identifier(AutomationElement element) => element.Properties.AutomationId.ValueOrDefault ?? "";
        var ownership = new DropdownOwnership(ListHandle, App.Pid);
        AutomationElement? expandedList = null;
        // A partial UIA tree cannot prove uniqueness, even for visible rows.
        (AutomationElement List, AutomationElement[] Items) Inspect(int selected, bool collapsed = false, bool finalRead = false)
        {
            var control = finalRead ? resolve(WindowCheck(!collapsed)) : Target();
            var lists = control.FindAllChildren().Where(c => c.ControlType == ControlType.List).ToArray();
            // Some providers hide the popup from the combo tree on close.
            // Keep the same provider in that case. A native proxy could mask
            // managed aliases. Recheck ownership and fetch all rows anew.
            if (collapsed && lists.Length == 0)
            {
                if (expandedList == null || expandedList.ControlType != ControlType.List)
                    throw new Refusal("Cannot verify the closed dropdown list.");
                lists = [expandedList];
            }
            if (lists.Length != 1) throw new Refusal("Cannot verify a single dropdown list.");
            var list = lists[0];
            if (!ownership.Matches(list.Properties.NativeWindowHandle.Value, Identifier(list)))
                throw new Refusal("Cannot verify dropdown list ownership.");
            if (!collapsed)
            {
                VerifyReadable(list);
                expandedList = list;
            }
            else if (list.Properties.ProcessId.Value != App.Pid || list.Properties.IsPassword.Value ||
                !list.Properties.IsEnabled.Value)
                throw new Refusal("Cannot verify the closed dropdown list.");
            var items = list.FindAllChildren().Where(c => c.ControlType == ControlType.ListItem).ToArray();
            if (items.Length != initial.Count) throw new Refusal("Incomplete dropdown list.");
            for (int i = 0; i < items.Length; i++)
            {
                var item = items[i];
                if (!ReadItem(item).IsSafe(App.Pid) || !item.Patterns.SelectionItem.IsSupported ||
                    item.Patterns.SelectionItem.Pattern.IsSelected.Value != (i == selected))
                    throw new Refusal("Cannot verify dropdown item state.");
            }
            return (list, items);
        }

        int Find(int selected, bool collapsed = false)
        {
            var items = Inspect(selected, collapsed, finalRead: collapsed).Items;
            int match = -1;
            for (int i = 0; i < items.Length; i++)
            {
                if (items[i].Properties.Name.Value != expected) continue;
                if (match >= 0) throw new Refusal("Multiple dropdown items match.");
                match = i;
            }
            if (match < 0) throw new Refusal("No exact dropdown item matches.");
            return match;
        }

        int InspectAndSelect()
        {
            int index = Find(initial.Index);
            Target();
            VerifyUnique(index);
            var (list, items) = Inspect(initial.Index);
            var item = items[index];
            if (ReadState() != initial || !ReadItem(item).IsSafe(App.Pid) ||
                item.Properties.Name.Value != expected ||
                item.Patterns.SelectionItem.Pattern.IsSelected.Value != (index == initial.Index))
                throw new Refusal("Dropdown changed before selection.");
            var selection = item.Patterns.SelectionItem.Pattern;
            // A provider can enumerate a row whose selection pattern acts on another list.
            IntPtr SelectionContainer()
            {
                var container = selection.SelectionContainer.Value;
                if (container == null || container.ControlType != ControlType.List ||
                    container.Properties.ProcessId.Value != App.Pid ||
                    IdentityCheck.SensitiveIdentifier.IsMatch(Identifier(container))) return 0;
                return container.Properties.NativeWindowHandle.Value;
            }
            if (!ownership.TrySelect(list.Properties.NativeWindowHandle.Value, Identifier(list),
                index, expected, () =>
                {
                    // A dropped-state handler can change native or managed
                    // labels, the selection, or the entire window set.
                    VerifyUnique(index);
                    RequireDropdownState(binding, true);
                    VerifyUnique(index);
                    if (ReadState() != initial) throw new Refusal("Dropdown changed before selection.");
                    var fresh = Inspect(initial.Index, finalRead: true).Items;
                    item = fresh[index];
                    selection = item.Patterns.SelectionItem.Pattern;
                    return fresh.Select(row => row.Properties.Name.Value);
                },
                () => ReadItem(item), SelectionContainer, initial, () =>
                {
                    VerifyUnique(index);
                    return ReadState();
                }, () =>
                {
                    CheckPin(WindowCheck(true));
                    if (index != initial.Index) selection.Select();
                }))
                throw new Refusal("Cannot verify unique dropdown item, ownership or safety.");
            // Some providers close the list during Select. When still visible,
            // re-enumerate fresh UIA rows against the new selection.
            if (Target().Patterns.ExpandCollapse.Pattern.ExpandCollapseState.Value == ExpandCollapseState.Expanded &&
                Find(index) != index)
                throw new Refusal("Cannot confirm exact dropdown selection.");
            return index;
        }
        int confirmedIndex;
        RequireDropdownState(binding, false);
        expanding = true;
        try
        {
            confirmedIndex = DropdownOwnership.WhileExpanded(expand.Expand, InspectAndSelect, () =>
            {
                if (pin == null) return; // Preserve the original pin failure.
                var pattern = Target().Patterns.ExpandCollapse.Pattern;
                if (pattern.ExpandCollapseState.Value == ExpandCollapseState.Expanded)
                {
                    RequireDropdownState(binding, true);
                    pattern.Collapse();
                }
            });
        }
        finally
        {
            // Refusals also need a strict check before the next command.
            expanding = false;
            try
            {
                if (pin != null)
                {
                    if (Target().Patterns.ExpandCollapse.Pattern.ExpandCollapseState.Value != ExpandCollapseState.Collapsed)
                        throw new Refusal("Cannot confirm dropdown closure.");
                    RequireDropdownState(binding, false);
                }
            }
            catch
            {
                pin = null;
                throw;
            }
        }
        VerifyUnique(confirmedIndex);
        if (Target().Patterns.ExpandCollapse.Pattern.ExpandCollapseState.Value != ExpandCollapseState.Collapsed ||
            ReadState() != (initial.Count, confirmedIndex))
            throw new Refusal("Cannot confirm exact dropdown selection.");
        if (!App.ComboText(owner, handle, expected)) throw new Refusal("Cannot confirm exact dropdown text.");
        RequireDropdownState(binding, false);
        // Recheck both managed labels and the native result after the last
        // popup query. A close handler can change either independently.
        if (!App.ComboText(owner, handle, expected)) throw new Refusal("Cannot confirm exact dropdown text.");
        if (Find(confirmedIndex, collapsed: true) != confirmedIndex)
            throw new Refusal("Cannot confirm exact dropdown selection.");
        VerifyUnique(confirmedIndex);
        if (ReadState() != (initial.Count, confirmedIndex) || ListHandle() != binding.List.Handle)
            throw new Refusal("Cannot confirm exact dropdown selection.");
        CheckPin(WindowCheck(false));
    }
}
