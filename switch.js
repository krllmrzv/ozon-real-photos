function badge(on) {
 chrome.action.setBadgeText({text:on?'ON':'OFF'});
 chrome.action.setBadgeBackgroundColor({color:on?'#08795c':'#555555'});
}
chrome.storage.local.get({on:true}).then(s=>badge(s.on));
chrome.action.onClicked.addListener(async()=>{
 const {on}=await chrome.storage.local.get({on:true});
 await chrome.storage.local.set({on:!on}); badge(!on);
});
