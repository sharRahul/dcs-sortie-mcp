-- Read-only mission diagnostics. No SAM/IADS state or task changes.
local function call(obj, method)
  if not obj or type(obj[method]) ~= 'function' then return 'unavailable' end
  local ok, value = pcall(obj[method], obj)
  if not ok then return 'error:' .. tostring(value) end
  if type(value) == 'table' then return #value end
  return tostring(value)
end
timer.scheduleFunction(function(_, now)
  local ok, err = pcall(function()
    local target = Unit.getByName('SAM-Target-1')
    if target and target:isExist() then
      local p = target:getPoint()
      env.info(string.format('[SAM-DIAG] t=%.1f target=%s x=%.1f z=%.1f alt=%.1f fuel=%s', now,
        target:getName(), p.x, p.z, p.y, call(target, 'getFuel')))
    end
    for _, name in ipairs({'SAM-Test', 'EWR-Test'}) do
      local group = Group.getByName(name)
      if group and group:isExist() then
        local controller = group:getController()
        local detected = controller:getDetectedTargets(Controller.Detection.RADAR) or {}
        local found = {}
        for _, contact in ipairs(detected) do
          local object = contact.object
          local good, objectName = pcall(function() return object:getName() end)
          found[#found + 1] = good and objectName or 'unknown'
        end
        env.info('[SAM-DIAG] group=' .. name .. ' radarContacts=' .. #detected .. ' names=' .. table.concat(found, ','))
        for _, unit in ipairs(group:getUnits()) do
          local radar, tracked = unit:getRadar()
          local ammo = unit:getAmmo() or {}
          local count = 0
          for _, store in ipairs(ammo) do count = count + (store.count or 0) end
          env.info('[SAM-DIAG] unit=' .. unit:getName() .. ' radar=' .. tostring(radar)
            .. ' ammo=' .. count .. ' ammoTypes=' .. #ammo .. ' life=' .. unit:getLife())
        end
      end
    end
    local iads = DCSMCP_IADS and DCSMCP_IADS.ToolsetTest
    if iads then
      for _, site in ipairs(iads:getSAMSites()) do
        env.info('[SAM-DIAG] site=' .. call(site, 'getDCSName') .. ' nato=' .. call(site, 'getNatoName')
          .. ' active=' .. call(site, 'isActive') .. ' autonomous=' .. call(site, 'getAutonomousState')
          .. ' hasAmmo=' .. call(site, 'hasRemainingAmmo') .. ' contacts=' .. call(site, 'getDetectedTargets'))
      end
    end
  end)
  if not ok then env.info('[SAM-DIAG] error=' .. tostring(err)) end
  if now < 600 then return now + 10 end
end, nil, timer.getTime() + 5)
