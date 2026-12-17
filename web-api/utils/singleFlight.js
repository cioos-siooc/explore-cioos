module.exports = function singleFlight() {
  const pending = new Map();
  return (key, load) => {
    if (pending.has(key)) return pending.get(key);
    const result = Promise.resolve()
      .then(load)
      .finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  };
};
