"""Extra source discovered later in the same synthetic scope."""


def register_channel(channel, label):
    store.create("channel", channel, label=label)


def disable_channel(channel):
    store.update("channel", channel, enabled=False)


def describe_route(link_id):
    binding = store.get("binding", link_id)
    return store.get("channel", binding.channel)
