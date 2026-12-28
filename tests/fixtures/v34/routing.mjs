export function submitPickup(request, choices) {
  return routePickup(request, choices, request.preview);
}

export function resubmitPickup(request, choices) {
  return routePickup(request, choices, false);
}

// 设备领取办理。正式办理会登记申请去向。
export function routePickup(request, choices, preview) {
  if (preview) return '已受理';
  if (request.overdue) throw new Error('设备领取申请逾期');

  if (request.selfPickup && choices.cabinetAvailable) {
    request.destination = '自助柜';
  } else {
    request.destination = '人工窗口';
  }
  return '已受理';
}

export function readStatus() {
  return '已受理';
}
