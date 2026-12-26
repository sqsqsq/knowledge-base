"""Synthetic code for static inspection only. No implementations, imports or real records."""


def bind(link_id, bank_card, channel):
    store.create("binding", link_id, card=bank_card, channel=channel)


def unbind(link_id):
    store.update("binding", link_id, state="RETIRED")


def sign(agreement_id, user):
    store.create("agreement", agreement_id, owner=user)


def revoke(agreement_id):
    store.update("agreement", agreement_id, state="REVOKED")


def display(agreement_id):
    return store.get("agreement", agreement_id)


def activate(link_id, agreement_id):
    binding = store.get("binding", link_id)
    if binding.state != "ACTIVE":
        return "BINDING_REQUIRED"
    consent = store.get("agreement", agreement_id)
    if consent.state == "REUSABLE":
        return "OPEN"
    send("authorization_requested", link_id)


def inspect_external(reference):
    return store.get("external_item", reference)


def receive(equipment_id, location):
    store.create("equipment", equipment_id, location=location)


def move(equipment_id, location):
    store.update("equipment", equipment_id, location=location)


def dispatch(equipment_id):
    unit = store.get("equipment", equipment_id)
    if unit.status != "READY":
        return "ON_HOLD"
    send("release_requested", equipment_id)


def notify(user_id):
    send("status_changed", user_id)
