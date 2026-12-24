let form = document.querySelector("form")!;
let times = Array.from(form.querySelectorAll<HTMLButtonElement>(".times button"));
let [adultRow, childRow] = form.querySelectorAll(".stepper");
let adults = counter(adultRow!, 1);
let children = counter(childRow!, 0);
let passenger = form.querySelector<HTMLInputElement>("#passenger")!;
let book = form.querySelector<HTMLButtonElement>("[type=submit]")!;
let reset = form.querySelector<HTMLButtonElement>("[type=reset]")!;
let progress = form.querySelector("progress")!;
let error = form.querySelector<HTMLElement>("[role=alert]")!;
let title = form.querySelector("#title")!;
let childFareBug = new URLSearchParams(location.search).get("bug") == "child-fare";

times.forEach(time => time.onclick = () => chooseDeparture(time));
form.onsubmit = submit;
form.onreset = () => {
    title.textContent = "Your ticket";
    book.hidden = false;
    reset.hidden = true;
    setLocked(false);
    adults.set(1);
    children.set(0);
    chooseDeparture(times[0]!);
};
updateTicket();

function counter(row: Element, minimum: number) {
    let minus = row.querySelector<HTMLButtonElement>("button:first-child")!;
    let plus = row.querySelector<HTMLButtonElement>("button:last-child")!;
    let count = row.querySelector("output")!;
    minus.onclick = () => set(value() - 1);
    plus.onclick = () => set(value() + 1);
    return { value, set, refresh };

    function value() {
        return Number(count.value);
    }

    function set(quantity: number) {
        count.value = String(quantity);
        updateTicket();
    }

    function refresh() {
        minus.disabled = passenger.disabled || value() == minimum;
        plus.disabled = passenger.disabled || value() == 4;
    }
}

function chooseDeparture(time: HTMLButtonElement) {
    times.forEach(button => button.setAttribute("aria-pressed", String(button == time)));
    updateTicket();
}

function updateTicket() {
    adults.refresh();
    children.refresh();
    let departure = times.find(time => time.ariaPressed == "true")!.textContent;
    let adultCount = adults.value();
    let childCount = children.value();
    let party = adultCount + (adultCount == 1 ? " adult" : " adults")
        + ", " + childCount + (childCount == 1 ? " child" : " children");
    let childPrice = childFareBug ? 12 : 6;
    form.querySelector("#summary")!.textContent = departure + " · " + party;
    form.querySelector("#fare")!.textContent = "$" + (adultCount * 12 + childCount * childPrice);
}

async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!passenger.value.trim()) {
        passenger.value = "";
        passenger.reportValidity();
        return;
    }

    error.hidden = true;
    progress.hidden = false;
    setLocked(true);
    try {
        let response = await fetch("/bookings", {
            method: "POST",
            body: JSON.stringify({
                passenger: passenger.value.trim(),
                departure: times.find(time => time.ariaPressed == "true")!.textContent,
                adults: adults.value(),
                children: children.value()
            })
        });
        if (!response.ok)
            throw new Error("Booking failed");

        title.textContent = "Booking confirmed";
        book.hidden = true;
        reset.hidden = false;
    } catch {
        error.hidden = false;
        setLocked(false);
    } finally {
        progress.hidden = true;
    }
}

function setLocked(locked: boolean) {
    passenger.disabled = book.disabled = locked;
    times.forEach(time => time.disabled = locked);
    updateTicket();
}
