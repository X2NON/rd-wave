
// moves go to the room's page, which is in the room
Games.tell = (op, d) => toMain({ fn: 'tell', op, d: d || {} });
toMain({ fn: 'hello' });
