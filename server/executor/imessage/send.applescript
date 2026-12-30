on deliver(accountID, chatID, recipientHandle, routeName, wordsToSend, filePath, expiry)
    if filePath is not "" then
        set payload to POSIX file filePath
    else
        set payload to wordsToSend
    end if
    tell application "Messages"
        with timeout of 4 seconds
            set originAccount to first account whose service type is iMessage and enabled is true
            if (id of originAccount as text) is not accountID then return "changed"
            if routeName is "iMessage" and (chatID is recipientHandle or chatID contains ";-;") then
                set destination to participant recipientHandle of originAccount
            else
                set destination to chat id chatID
                if (id of destination as text) is not chatID then return "changed"
                set transport to service type of account of destination
                if routeName is "iMessage" and transport is not iMessage then return "changed"
                if routeName is not "iMessage" and transport is iMessage then return "changed"
            end if
            if (current date) ≥ expiry then return "expired"
            send payload to destination
            return "sent"
        end timeout
    end tell
end deliver
