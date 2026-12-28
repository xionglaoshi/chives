// A retrospective can explain an edit but must never authorize it.
export function weeklyWindow(dates:readonly string[],through:string,screened:boolean,target:number){
  if(!screened){
    const history=dates.filter(day=>day<=through).slice(-40);
    if(history.length>=40&&history.at(-1)===through)return {screen:true,days:history};
  }
  const independent=dates.filter(day=>day>through).slice(-target);
  if(independent.length>=40)return {screen:false,days:independent};
}
